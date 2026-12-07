//! Renaming a name in a Typst note (F2): where it's set (with `#let`, as a function's input, or by
//! a `for` loop) and everywhere it's used, found with Typst's own editor helpers, so a different
//! name written the same (a later `#let`, a `columns:` setting, a field like `data.first`) is left
//! alone. See tests/renaming.rs. Positions are in UTF-16 code units, like the editor.

use crate::typst_world::NoteWorld;
use serde::Serialize;
use std::collections::HashSet;
use typst::World;
use typst::syntax::ast::{self, AstNode};
use typst::syntax::{LinkedNode, Side, Source, Span, SyntaxKind};
use typst_ide::{named_items, NamedItem};

/// Replace `from..to` with `insert`.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Edit {
    pub from: usize,
    pub to: usize,
    pub insert: String,
}

/// A name in the note, and where it is.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NameAt {
    pub name: String,
    pub from: usize,
    pub to: usize,
}

/// The name at the cursor (or just before it), if there is one.
pub fn name_at(note: &str, cursor: usize) -> Option<NameAt> {
    let world = NoteWorld::new(note.to_string());
    let source = world.source_text();
    let root = LinkedNode::new(source.root());
    let leaf = leaf_at(source, &root, cursor)?;
    if place(&leaf) == Place::NotAName {
        return None;
    }
    Some(NameAt { name: leaf.leaf_text().to_string(), from: utf16(source, leaf.offset())?, to: utf16(source, leaf.range().end)? })
}

/// The edits renaming the name at the cursor to `new_name`, or why it can't be renamed.
pub fn rename(note: &str, cursor: usize, new_name: &str) -> Result<Vec<Edit>, String> {
    let world = NoteWorld::new(note.to_string());
    let source = world.source_text();
    let root = LinkedNode::new(source.root());
    let nothing = || "There’s no name here to rename.".to_string();
    let leaf = leaf_at(source, &root, cursor).ok_or_else(nothing)?;
    let name = leaf.leaf_text().to_string();
    let target = match resolve(&world, &leaf) {
        Resolved::Here(span) => span,
        Resolved::OtherFile => return Err(format!("“{name}” comes from another file: rename it there.")),
        Resolved::Nowhere if is_typsts_own(&world, &name) => {
            return Err(format!("“{name}” is one of Typst’s own, so it can’t be renamed."));
        }
        Resolved::Nowhere | Resolved::NotAName => return Err(nothing()),
    };
    if !is_name(new_name) {
        return Err(format!("“{new_name}” can’t be a name: use letters, digits, - and _, starting with a letter."));
    }
    if new_name == name {
        return Ok(vec![]);
    }
    let mut names = vec![];
    collect_names(&root, &mut names);
    if names.iter().any(|node| node.leaf_text() == new_name) {
        return Err(format!("“{new_name}” is already used in this note."));
    }
    names
        .iter()
        .filter(|node| node.leaf_text() == name.as_str() && resolve(&world, node) == Resolved::Here(target))
        .map(|node| {
            Ok(Edit { from: utf16(source, node.offset()).ok_or_else(nothing)?, to: utf16(source, node.range().end).ok_or_else(nothing)?, insert: new_name.to_string() })
        })
        .collect()
}

/// The identifier at the cursor: the one it's in or right after.
fn leaf_at<'a>(source: &Source, root: &LinkedNode<'a>, cursor: usize) -> Option<LinkedNode<'a>> {
    let byte = source.lines().utf16_to_byte(cursor)?;
    [Side::After, Side::Before]
        .into_iter()
        .filter_map(|side| root.leaf_at(byte, side))
        .find(|leaf| matches!(leaf.kind(), SyntaxKind::Ident | SyntaxKind::MathIdent))
}

fn utf16(source: &Source, byte: usize) -> Option<usize> {
    source.lines().byte_to_utf16(byte)
}

/// Every identifier in the note.
fn collect_names<'a>(node: &LinkedNode<'a>, names: &mut Vec<LinkedNode<'a>>) {
    if matches!(node.kind(), SyntaxKind::Ident | SyntaxKind::MathIdent) {
        names.push(node.clone());
    }
    for child in node.children() {
        collect_names(&child, names);
    }
}

#[derive(Debug, PartialEq)]
enum Place {
    /// Where a name is set: by `#let`, as a function's input, or by a `for` loop.
    Sets,
    /// Where a name is brought in from another file, by `#import`.
    Imports,
    /// Where a name is used.
    Uses,
    /// Written like a name, but not one: a setting's name (`columns:`) or a field (`data.first`).
    NotAName,
}

/// What an identifier is, from where it's written.
fn place(node: &LinkedNode) -> Place {
    let Some(parent) = node.parent() else { return Place::Uses };
    let span = node.span();
    let is = |idents: Vec<ast::Ident>| idents.iter().any(|ident| ident.span() == span);
    // Walk up through patterns (like `(a, b)`) to what they belong to.
    let mut owner = Some(parent.clone());
    while let Some(candidate) = owner {
        if let Some(binding) = candidate.cast::<ast::LetBinding>() {
            if is(binding.kind().bindings()) {
                return Place::Sets;
            }
            break;
        }
        if let Some(for_loop) = candidate.cast::<ast::ForLoop>() {
            if is(for_loop.pattern().bindings()) {
                return Place::Sets;
            }
            break;
        }
        if let Some(closure) = candidate.cast::<ast::Closure>() {
            let sets = closure.params().children().any(|param| match param {
                ast::Param::Pos(pattern) => is(pattern.bindings()),
                ast::Param::Named(named) => named.name().span() == span,
                ast::Param::Spread(spread) => spread.sink_ident().is_some_and(|ident| ident.span() == span),
            });
            if sets || closure.name().is_some_and(|name| name.span() == span) {
                return Place::Sets;
            }
            break;
        }
        if let Some(import) = candidate.cast::<ast::ModuleImport>() {
            let imported = match import.imports() {
                Some(ast::Imports::Items(items)) => items.iter().any(|item| item.bound_name().span() == span),
                _ => false,
            };
            if imported || import.new_name().is_some_and(|name| name.span() == span) {
                return Place::Imports;
            }
            return Place::NotAName;
        }
        if !matches!(candidate.kind(), SyntaxKind::Destructuring | SyntaxKind::Params | SyntaxKind::Named | SyntaxKind::Spread) {
            break;
        }
        owner = candidate.parent().cloned();
    }
    let first_child = parent.children().next().is_some_and(|first| first.span() == span);
    match parent.kind() {
        SyntaxKind::Named if first_child => Place::NotAName,
        SyntaxKind::FieldAccess | SyntaxKind::MathFieldAccess if !first_child => Place::NotAName,
        _ => Place::Uses,
    }
}

#[derive(Debug, PartialEq)]
enum Resolved {
    /// Set in this note, at this name.
    Here(Span),
    OtherFile,
    /// Not set anywhere (one of Typst's own, or a mistake).
    Nowhere,
    NotAName,
}

/// Where the name an identifier means is set.
fn resolve(world: &NoteWorld, node: &LinkedNode) -> Resolved {
    match place(node) {
        Place::Sets => Resolved::Here(node.span()),
        Place::Imports => Resolved::OtherFile,
        Place::NotAName => Resolved::NotAName,
        Place::Uses => {
            let name = node.leaf_text().clone();
            named_items(world, node.clone(), |item| match item {
                NamedItem::Var(ident) | NamedItem::Fn(ident) => (ident.get() == &name).then(|| Resolved::Here(ident.span())),
                NamedItem::Module(item, ..) | NamedItem::Import(item, ..) => (item == &name).then_some(Resolved::OtherFile),
            })
            .unwrap_or(Resolved::Nowhere)
        }
    }
}

fn is_typsts_own(world: &NoteWorld, name: &str) -> bool {
    let library = world.library();
    library.global.scope().get(name).is_some() || library.math.scope().get(name).is_some()
}

/// Whether text can be a name: an identifier that isn't one of Typst's words (like `let`).
fn is_name(text: &str) -> bool {
    if !typst::syntax::is_ident(text) || !text.starts_with(|c: char| c.is_alphabetic()) {
        return false;
    }
    let code = format!("#let {text} = 1");
    let markup = typst::syntax::parse(&code);
    let names: HashSet<String> = markup
        .children()
        .filter_map(|node| node.cast::<ast::LetBinding>())
        .flat_map(|binding| binding.kind().bindings())
        .map(|ident| ident.get().to_string())
        .collect();
    markup.errors_and_warnings().0.is_empty() && names.contains(text)
}
