//! Spec: data files (CSV, JSON, YAML…) and other notes used from a Typst note, like
//! `#csv("results.csv")` or `#import "macros.typ"`. The pages could always read the workspace's
//! files; the writing view's drawn blocks and Typst's suggestions can too, with paths from the
//! note's own folder, and never outside the workspace.
//!
//! A drawn block is drawn on its own, so it's given the note's `#let` and `#import` lines written
//! before it (its "context"): a table can show `data` from `#let data = csv("results.csv")`.

use std::fs;
use tempfile::TempDir;
use typei_lib::completions::complete_at;
use typei_lib::maths::{render_block, render_block_in};
use typei_lib::workspace::open_folder;

const CSV: &str = "Model,Year\nTransformer,2017\nBERT,2018\n";

/// A workspace with a CSV file, an image, a Typst file of macros, a hidden file, and a subfolder.
fn workspace() -> TempDir {
    let folder = TempDir::new().unwrap();
    open_folder(folder.path()).unwrap();
    fs::write(folder.path().join("results.csv"), CSV).unwrap();
    fs::write(folder.path().join("config.json"), "{\"title\": \"Notes\"}").unwrap();
    fs::write(folder.path().join("photo.png"), b"not really a png").unwrap();
    fs::write(folder.path().join("macros.typ"), "#let shout(it) = upper(it)").unwrap();
    fs::write(folder.path().join(".secret.csv"), "a,b\n").unwrap();
    fs::create_dir(folder.path().join("papers")).unwrap();
    fs::write(folder.path().join("papers/scores.csv"), "a,b\n1,2\n").unwrap();
    folder
}

const CSV_TABLE: &str = "#table(columns: 2, ..csv(\"results.csv\").flatten())";

mod drawing_a_block_that_reads_a_file {
    use super::*;

    #[test]
    fn a_table_made_from_a_csv_file_is_drawn() {
        let workspace = workspace();

        assert!(render_block_in(CSV_TABLE, "", workspace.path(), "Note.typ").is_ok());
    }

    #[test]
    fn the_path_starts_from_the_notes_own_folder() {
        let workspace = workspace();
        let block = "#table(columns: 2, ..csv(\"scores.csv\").flatten())";

        assert!(render_block_in(block, "", workspace.path(), "papers/Note.typ").is_ok());
        assert!(render_block_in(block, "", workspace.path(), "Note.typ").is_err());
    }

    #[test]
    fn a_missing_file_is_explained() {
        let workspace = workspace();

        let error = render_block_in("#table(..csv(\"missing.csv\").flatten())", "", workspace.path(), "Note.typ").unwrap_err();

        assert!(error.contains("not found"), "{error}");
    }

    #[test]
    fn nothing_outside_the_workspace_can_be_read() {
        let workspace = workspace();
        let outside = workspace.path().parent().unwrap().join("outside.csv");
        fs::write(&outside, "a,b\n").unwrap();

        let block = "#table(columns: 2, ..csv(\"../outside.csv\").flatten())";

        assert!(render_block_in(block, "", workspace.path(), "Note.typ").is_err());
        let _ = fs::remove_file(outside);
    }

    /// Without a workspace (like a note opened on its own), there are no files to read.
    #[test]
    fn without_a_workspace_files_cant_be_read() {
        assert!(render_block(CSV_TABLE).is_err());
    }
}

mod a_blocks_context {
    use super::*;

    const DATA: &str = "#let data = csv(\"results.csv\")\n";
    const TABLE: &str = "#table(\n  columns: data.first().len(),\n  table.header(..data.first()),\n  ..data.slice(1).flatten(),\n)";

    #[test]
    fn a_table_can_use_a_variable_set_before_it() {
        let workspace = workspace();

        assert!(render_block_in(TABLE, DATA, workspace.path(), "Note.typ").is_ok());
        assert_eq!(render_block_in(TABLE, "", workspace.path(), "Note.typ").unwrap_err(), "Unknown variable: data.");
    }

    #[test]
    fn a_table_can_use_what_is_imported_from_another_file() {
        let workspace = workspace();
        let context = "#import \"macros.typ\": shout\n";

        assert!(render_block_in("#table([#shout[hello]])", context, workspace.path(), "Note.typ").is_ok());
    }

    /// The context is only for names: text or rules in it would change how the block looks.
    #[test]
    fn the_context_can_only_be_let_and_import_lines() {
        let workspace = workspace();

        for context in ["Some text\n", "#set text(size: 30pt)\n", "#pagebreak()\n"] {
            assert!(render_block_in("#table([A])", context, workspace.path(), "Note.typ").is_err(), "{context:?}");
        }
    }

    #[test]
    fn several_lines_can_be_given() {
        let workspace = workspace();
        let context = "#let data = csv(\"results.csv\")\n#let header = data.first()\n";

        assert!(render_block_in("#table(columns: header.len(), ..header)", context, workspace.path(), "Note.typ").is_ok());
    }

    #[test]
    fn a_mistake_in_the_context_is_explained() {
        let workspace = workspace();

        let error = render_block_in(TABLE, "#let data = csv(\"\")\n", workspace.path(), "Note.typ").unwrap_err();

        assert!(!error.is_empty());
    }
}

/// A CSV file's table as the app writes it in a note (dropping the file, the "/" menu): its rows
/// read by name, its first 6 columns and first 10 rows (see src/editor/dataCode.ts).
mod a_csv_files_table {
    use super::*;
    use std::time::Instant;

    /// The table, showing `rows`.
    fn table(rows: &str) -> String {
        format!("#table(\n  columns: shown.len(),\n  table.header(..shown),\n  ..{rows}.map(row => shown.map(name => row.at(name))).flatten(),\n)")
    }

    /// The table in a figure, its caption saying what's left out.
    fn figure(rows: &str, caption: &str) -> String {
        format!("#figure(\n  {},\n  caption: [{caption}],\n)", table(rows).trim_start_matches('#'))
    }

    #[test]
    fn a_big_file_s_first_rows_and_columns_are_drawn_quickly() {
        let workspace = workspace();
        let header: Vec<String> = (1..=20).map(|c| format!("column {c}")).collect();
        let mut csv = header.join(",") + "\n";
        for row in 1..=2000 {
            let cells: Vec<String> = (1..=20).map(|c| format!("\"row {row}, a long cell that goes on, column {c}\"")).collect();
            csv += &(cells.join(",") + "\n");
        }
        fs::write(workspace.path().join("big.csv"), csv).unwrap();
        // (Typst loads its fonts the first time.)
        render_block_in(CSV_TABLE, "", workspace.path(), "Note.typ").unwrap();
        let context = "#let big = csv(\"big.csv\", row-type: dictionary)\n\
                       #let shown = (\"column 1\", \"column 2\", \"column 3\", \"column 4\", \"column 5\", \"column 6\")\n";

        let started = Instant::now();
        let caption = "First 10 of #big.len() rows, #shown.len() of #big.first().len() columns";
        let drawn = render_block_in(&figure("big.slice(0, 10)", caption), context, workspace.path(), "Note.typ");

        assert!(drawn.is_ok(), "{drawn:?}");
        assert!(started.elapsed().as_secs_f64() < 3.0, "took {:?}", started.elapsed());
    }

    #[test]
    fn a_small_file_is_drawn_whole() {
        let workspace = workspace();
        let context = "#let results = csv(\"results.csv\", row-type: dictionary)\n#let shown = (\"Model\", \"Year\")\n";

        let drawn = render_block_in(&table("results"), context, workspace.path(), "Note.typ");

        assert!(drawn.is_ok(), "{drawn:?}");
    }

    /// (The "/" menu's, written before the file is chosen.)
    #[test]
    fn with_its_shape_not_known_at_most_6_columns_and_10_rows_are_drawn_even_if_it_has_fewer() {
        let workspace = workspace();
        let context = "#let data = csv(\"results.csv\", row-type: dictionary)\n#let shown = data.first().keys().slice(0, calc.min(6, data.first().len()))\n";

        let caption = "First #calc.min(10, data.len()) of #data.len() rows, #shown.len() of #data.first().len() columns";
        let drawn = render_block_in(&figure("data.slice(0, calc.min(10, data.len()))", caption), context, workspace.path(), "Note.typ");

        assert!(drawn.is_ok(), "{drawn:?}");
    }

    /// The table builder's code with every choice made (tests/table-builder.test.ts): filtered,
    /// sorted by number, its own names and alignment, academic lines, shading and a caption.
    #[test]
    fn the_builders_code_with_every_choice_is_drawn() {
        let workspace = workspace();
        fs::write(workspace.path().join("talks.csv"), "id,title,year,score\n1,Intro to Python,2024,4.5\n2,Rust for all,2023,3\n3,Python tips,2024,4\n").unwrap();
        let context = "#let talks = csv(\"talks.csv\", row-type: dictionary)\n\
                       #let shown = (\"title\", \"year\", \"score\")\n\
                       #let picked = talks.filter(row => row.at(\"title\").contains(\"Python\") and row.at(\"year\") != \"2022\" and float(row.at(\"score\")) >= 4 and row.at(\"id\").starts-with(\"1\") and row.at(\"id\") != \"\").sorted(key: row => float(row.at(\"score\"))).rev()\n";
        let block = "#figure(\n  table(\n    columns: shown.len(),\n    stroke: none,\n    \
                     fill: (x, y) => if y == 0 { luma(235) } else if calc.even(y) { luma(245) },\n    \
                     align: (left, auto, right),\n    inset: 8pt,\n    table.hline(stroke: 1pt),\n    \
                     table.header(\"Talk\", \"year\", \"Score\"),\n    table.hline(stroke: 0.5pt),\n    \
                     ..picked.slice(0, calc.min(25, picked.len())).map(row => shown.map(name => row.at(name))).flatten(),\n    \
                     table.hline(stroke: 1pt),\n  ),\n  caption: [Talks \\[so far\\] at \\$5],\n)";

        let drawn = render_block_in(block, context, workspace.path(), "Note.typ");

        assert!(drawn.is_ok(), "{drawn:?}");
    }

    #[test]
    fn the_builders_code_for_the_last_rows_is_drawn_even_with_fewer_rows() {
        let workspace = workspace();
        fs::write(workspace.path().join("talks.csv"), "id,title\n1,Intro\n2,Rust\n").unwrap();
        let context = "#let talks = csv(\"talks.csv\", row-type: dictionary)\n#let shown = (\"id\", \"title\")\n";
        let block = "#figure(\n  table(\n    columns: shown.len(),\n    table.header(..shown),\n    \
                     ..talks.slice(calc.max(0, talks.len() - 10)).map(row => shown.map(name => row.at(name))).flatten(),\n  ),\n  \
                     caption: [Last #calc.min(10, talks.len()) of #talks.len() rows],\n)";

        let drawn = render_block_in(block, context, workspace.path(), "Note.typ");

        assert!(drawn.is_ok(), "{drawn:?}");
    }

    #[test]
    fn the_builders_code_for_rows_from_several_parts_is_drawn_even_past_the_files_end() {
        let workspace = workspace();
        fs::write(workspace.path().join("talks.csv"), "id,title\n1,Intro\n2,Rust\n3,Tips\n").unwrap();
        let context = "#let talks = csv(\"talks.csv\", row-type: dictionary)\n#let shown = (\"id\", \"title\")\n\
                       #let kept = range(talks.len()).filter(i => i < 1 or i >= talks.len() - 5 or (i >= 44 and i < 50))\n";
        let block = "#figure(\n  table(\n    columns: shown.len(),\n    table.header(..shown),\n    \
                     ..kept.map(i => talks.at(i)).map(row => shown.map(name => row.at(name))).flatten(),\n  ),\n  \
                     caption: [#kept.len() of #talks.len() rows],\n)";

        let drawn = render_block_in(block, context, workspace.path(), "Note.typ");

        assert!(drawn.is_ok(), "{drawn:?}");
    }
}

mod suggesting_files {
    use super::*;

    /// The labels suggested with the cursor at `|`, in a note at `note`.
    fn labels(note: &str, text_with_cursor: &str) -> Vec<String> {
        let workspace = workspace();
        let cursor = text_with_cursor.split_once('|').unwrap().0.encode_utf16().count();
        complete_at(&text_with_cursor.replace('|', ""), cursor, false, workspace.path(), note)
            .map(|s| s.items.into_iter().map(|i| i.label).collect())
            .unwrap_or_default()
    }

    #[test]
    fn inside_csv_the_workspaces_csv_files_are_suggested() {
        let labels = labels("Note.typ", "#csv(\"|\")");

        assert!(labels.contains(&"\"results.csv\"".to_string()), "{labels:?}");
        assert!(labels.contains(&"\"papers/scores.csv\"".to_string()), "{labels:?}");
        assert!(!labels.iter().any(|l| l.contains("photo.png") || l.contains("config.json")), "{labels:?}");
    }

    #[test]
    fn inside_json_the_json_files_are_suggested() {
        assert!(labels("Note.typ", "#json(\"|\")").contains(&"\"config.json\"".to_string()));
    }

    #[test]
    fn paths_start_from_the_notes_own_folder() {
        let labels = labels("papers/Note.typ", "#csv(\"|\")");

        assert!(labels.contains(&"\"scores.csv\"".to_string()), "{labels:?}");
        assert!(labels.contains(&"\"../results.csv\"".to_string()), "{labels:?}");
    }

    #[test]
    fn hidden_files_are_not_suggested() {
        assert!(!labels("Note.typ", "#csv(\"|\")").iter().any(|l| l.contains("secret")));
    }

    #[test]
    fn importing_suggests_the_workspaces_typst_files() {
        let labels = labels("Note.typ", "#import \"|\"");

        assert!(labels.contains(&"\"macros.typ\"".to_string()), "{labels:?}");
    }

    /// What a file defines is known too, once it's imported.
    #[test]
    fn what_another_file_defines_is_suggested_after_importing_it() {
        let labels = labels("Note.typ", "#import \"macros.typ\": |");

        assert!(labels.contains(&"shout".to_string()), "{labels:?}");
    }
}
