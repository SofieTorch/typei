//! Spec: renaming a name in a Typst note (F2, like in VS Code). The name set with `#let` (or a
//! function's input, or a `for` loop's) is renamed where it's set and everywhere it's used, and
//! nowhere else: not a different name that happens to be written the same, not a table's
//! `columns:` setting, not a field like `data.first`. Positions are counted like the editor counts.

use typei_lib::renaming::{name_at, rename, Edit};

/// The note with the cursor at `|`: its text, and the cursor.
fn at_cursor(text_with_cursor: &str) -> (String, usize) {
    let cursor = text_with_cursor.split_once('|').unwrap().0.encode_utf16().count();
    (text_with_cursor.replace('|', ""), cursor)
}

/// The note after renaming the name at `|` to `new_name`.
fn renamed(text_with_cursor: &str, new_name: &str) -> String {
    let (text, cursor) = at_cursor(text_with_cursor);
    let edits = rename(&text, cursor, new_name).unwrap_or_else(|e| panic!("couldn't rename: {e}"));
    apply(&text, &edits)
}

fn apply(text: &str, edits: &[Edit]) -> String {
    let mut units: Vec<u16> = text.encode_utf16().collect();
    let mut sorted = edits.to_vec();
    sorted.sort_by_key(|e| std::cmp::Reverse(e.from));
    for edit in sorted {
        units.splice(edit.from..edit.to, edit.insert.encode_utf16());
    }
    String::from_utf16(&units).unwrap()
}

fn refusal(text_with_cursor: &str, new_name: &str) -> String {
    let (text, cursor) = at_cursor(text_with_cursor);
    rename(&text, cursor, new_name).unwrap_err()
}

mod what_is_renamed {
    use super::*;

    #[test]
    fn a_variable_where_its_set_and_everywhere_its_used() {
        assert_eq!(
            renamed("#let da|ta = csv(\"r.csv\")\n#table(columns: data.first().len(), ..data.flatten())", "results"),
            "#let results = csv(\"r.csv\")\n#table(columns: results.first().len(), ..results.flatten())",
        );
    }

    #[test]
    fn from_any_place_its_used() {
        assert_eq!(renamed("#let x = 1\n#x and #(x| + 1)", "count"), "#let count = 1\n#count and #(count + 1)");
    }

    #[test]
    fn a_function_and_its_calls() {
        assert_eq!(renamed("#let sh|out(it) = upper(it)\n#shout[hi] #shout[there]", "loud"), "#let loud(it) = upper(it)\n#loud[hi] #loud[there]");
    }

    #[test]
    fn a_functions_input_only_inside_the_function() {
        assert_eq!(renamed("#let it = 1\n#let shout(i|t) = upper(it)\n#it", "body"), "#let it = 1\n#let shout(body) = upper(body)\n#it");
    }

    #[test]
    fn a_name_used_in_maths() {
        assert_eq!(renamed("#let ra|te = 2\n$ y = rate x $", "k"), "#let k = 2\n$ y = k x $");
    }

    /// A later `#let` with the same name is a different variable from there on.
    #[test]
    fn not_a_different_variable_with_the_same_name() {
        assert_eq!(renamed("#let x| = 1\n#x\n#let x = 2\n#x", "first"), "#let first = 1\n#first\n#let x = 2\n#x");
    }

    #[test]
    fn not_a_setting_or_a_field_written_the_same() {
        assert_eq!(
            renamed("#let col|umns = 2\n#table(columns: columns)\n#let d = (columns: 1)\n#d.columns", "n"),
            "#let n = 2\n#table(columns: n)\n#let d = (columns: 1)\n#d.columns",
        );
    }

    #[test]
    fn names_in_a_destructuring_let() {
        assert_eq!(renamed("#let (a|, b) = (1, 2)\n#a #b", "first"), "#let (first, b) = (1, 2)\n#first #b");
    }

    #[test]
    fn a_for_loops_name() {
        assert_eq!(renamed("#for ro|w in (1, 2) [#row]", "item"), "#for item in (1, 2) [#item]");
    }
}

mod finding_the_name_at_the_cursor {
    use super::*;

    #[test]
    fn says_the_name_and_where_it_is() {
        let (text, cursor) = at_cursor("#let x = 1\n#(x| + 1)");
        let name = name_at(&text, cursor).unwrap();

        assert_eq!((name.name.as_str(), name.from, name.to), ("x", 13, 14));
    }

    #[test]
    fn works_with_the_cursor_just_after_the_name() {
        let (text, cursor) = at_cursor("#let data| = 1");

        assert_eq!(name_at(&text, cursor).unwrap().name, "data");
    }

    #[test]
    fn counts_positions_like_the_editor() {
        let (text, cursor) = at_cursor("é 😀 #let x = 1\n#x|");
        let name = name_at(&text, cursor).unwrap();

        assert_eq!((name.from, name.to), (17, 18));
    }

    #[test]
    fn there_is_none_in_plain_text() {
        let (text, cursor) = at_cursor("Some te|xt");

        assert!(name_at(&text, cursor).is_none());
    }
}

mod what_cant_be_renamed {
    use super::*;

    #[test]
    fn typsts_own_functions() {
        assert_eq!(refusal("#up|per[hi]", "big"), "“upper” is one of Typst’s own, so it can’t be renamed.");
    }

    #[test]
    fn plain_text() {
        assert_eq!(refusal("Some te|xt", "x"), "There’s no name here to rename.");
    }

    #[test]
    fn a_name_from_another_file() {
        assert_eq!(
            refusal("#import \"macros.typ\": shout\n#sho|ut[hi]", "loud"),
            "“shout” comes from another file: rename it there.",
        );
    }

    #[test]
    fn to_something_that_isnt_a_name() {
        for bad in ["", "two words", "1st", "a.b", "let"] {
            assert_eq!(refusal("#let x| = 1", bad), format!("“{bad}” can’t be a name: use letters, digits, - and _, starting with a letter."));
        }
    }

    /// It would then mean the other one in some places.
    #[test]
    fn to_a_name_already_used_in_the_note() {
        assert_eq!(refusal("#let x| = 1\n#let y = 2\n#(x + y)", "y"), "“y” is already used in this note.");
    }

    #[test]
    fn to_one_of_typsts_own_names_that_the_note_uses() {
        assert_eq!(refusal("#let x| = 1\n#upper[#x]", "upper"), "“upper” is already used in this note.");
    }
}
