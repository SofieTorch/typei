//! Spec: reading a data file (CSV, TSV, JSON, YAML, TOML, XML) for the data viewer, the way a
//! note reads it: with Typst's own `csv()`, `json()`… So what the viewer shows is exactly what a
//! note gets (text stays text, numbers are integers or floats, keys keep their order), and a file
//! Typst can't read is explained with Typst's own words.

use std::fs;
use tempfile::TempDir;
use typei_lib::data::{read_data, typst_function, DataValue, SHOWN_ITEMS};
use typei_lib::workspace::open_folder;

fn workspace(files: &[(&str, &str)]) -> TempDir {
    let folder = TempDir::new().unwrap();
    open_folder(folder.path()).unwrap();
    for (path, contents) in files {
        let path = folder.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }
    folder
}

fn read(file: &str, contents: &str) -> Result<DataValue, String> {
    let workspace = workspace(&[(file, contents)]);
    read_data(workspace.path(), file)
}

fn s(text: &str) -> DataValue {
    DataValue::String { value: text.into() }
}
fn row(cells: &[&str]) -> DataValue {
    DataValue::Array { total: cells.len(), items: cells.iter().map(|c| s(c)).collect() }
}
fn rows(rows: Vec<DataValue>) -> DataValue {
    DataValue::Array { total: rows.len(), items: rows }
}

mod how_each_format_is_read {
    use super::*;

    #[test]
    fn a_csv_file_is_rows_of_text_header_included() {
        assert_eq!(
            read("results.csv", "Model,Year\nTransformer,2017\n").unwrap(),
            rows(vec![row(&["Model", "Year"]), row(&["Transformer", "2017"])]),
        );
    }

    #[test]
    fn a_tsv_file_is_split_at_tabs() {
        assert_eq!(read("scores.tsv", "a\tb,c\n1\t2\n").unwrap(), rows(vec![row(&["a", "b,c"]), row(&["1", "2"])]));
    }

    #[test]
    fn json_keeps_its_types_and_the_order_of_its_keys() {
        assert_eq!(
            read("config.json", r#"{"title": "Notes", "year": 2024, "ratio": 0.5, "draft": true, "editor": null, "tags": ["a"]}"#).unwrap(),
            DataValue::Dictionary {
                entries: vec![
                    ("title".into(), s("Notes")),
                    ("year".into(), DataValue::Integer { value: 2024 }),
                    ("ratio".into(), DataValue::Float { value: 0.5 }),
                    ("draft".into(), DataValue::Boolean { value: true }),
                    ("editor".into(), DataValue::None),
                    ("tags".into(), rows(vec![s("a")])),
                ],
            },
        );
    }

    #[test]
    fn yaml_both_extensions() {
        let expected = DataValue::Dictionary { entries: vec![("name".into(), s("Ada"))] };

        assert_eq!(read("people.yaml", "name: Ada\n").unwrap(), expected);
        assert_eq!(read("people.yml", "name: Ada\n").unwrap(), expected);
    }

    #[test]
    fn toml() {
        assert_eq!(
            read("book.toml", "[book]\npages = 120\n").unwrap(),
            DataValue::Dictionary {
                entries: vec![("book".into(), DataValue::Dictionary { entries: vec![("pages".into(), DataValue::Integer { value: 120 })] })],
            },
        );
    }

    /// Typst reads XML as elements: dictionaries with a tag, attributes and children.
    #[test]
    fn xml_as_typst_s_elements() {
        let DataValue::Array { items, .. } = read("feed.xml", "<feed lang=\"en\"><title>News</title></feed>").unwrap() else {
            panic!("XML is a list of elements");
        };
        let DataValue::Dictionary { entries } = &items[0] else { panic!("an element is a dictionary") };
        let keys: Vec<&str> = entries.iter().map(|(key, _)| key.as_str()).collect();

        for key in ["tag", "attrs", "children"] {
            assert!(keys.contains(&key), "{keys:?}");
        }
        assert_eq!(entries.iter().find(|(key, _)| key == "tag").unwrap().1, s("feed"));
    }

    #[test]
    fn a_file_in_a_folder() {
        let workspace = workspace(&[("data/papers/results.csv", "a,b\n")]);

        assert_eq!(read_data(workspace.path(), "data/papers/results.csv").unwrap(), rows(vec![row(&["a", "b"])]));
    }
}

mod which_typst_function_reads_it {
    use super::*;

    #[test]
    fn by_its_extension_whatever_its_case() {
        assert_eq!(typst_function("a.csv"), Some("csv"));
        assert_eq!(typst_function("a.TSV"), Some("csv"));
        assert_eq!(typst_function("a.json"), Some("json"));
        assert_eq!(typst_function("a.yml"), Some("yaml"));
        assert_eq!(typst_function("a.yaml"), Some("yaml"));
        assert_eq!(typst_function("a.toml"), Some("toml"));
        assert_eq!(typst_function("a.xml"), Some("xml"));
    }

    #[test]
    fn other_files_are_not_data_files() {
        assert_eq!(typst_function("note.typ"), None);
        assert_eq!(typst_function("photo.png"), None);
        assert_eq!(typst_function("csv"), None);
    }
}

mod big_files {
    use super::*;

    /// A file with many rows isn't sent to the window whole: the first ones, and how many there are.
    #[test]
    fn only_the_first_items_of_a_long_list_are_given_with_how_many_there_are() {
        let csv: String = (0..SHOWN_ITEMS + 50).map(|i| format!("{i},x\n")).collect();

        let DataValue::Array { items, total } = read("big.csv", &csv).unwrap() else { panic!() };

        assert_eq!(total, SHOWN_ITEMS + 50);
        assert_eq!(items.len(), SHOWN_ITEMS);
        assert_eq!(items[0], row(&["0", "x"]));
    }
}

mod what_cant_be_read {
    use super::*;

    #[test]
    fn a_broken_file_is_explained_in_typsts_words() {
        let error = read("config.json", "{\"title\": ").unwrap_err();

        assert!(error.starts_with("Failed to parse JSON"), "{error}");
    }

    #[test]
    fn a_csv_with_rows_of_different_lengths_is_explained() {
        let error = read("results.csv", "a,b\n1,2,3\n").unwrap_err();

        assert!(error.to_lowercase().contains("csv"), "{error}");
    }

    #[test]
    fn a_missing_file() {
        let workspace = workspace(&[]);

        assert!(read_data(workspace.path(), "missing.csv").is_err());
    }

    #[test]
    fn a_file_that_isnt_a_data_file() {
        let workspace = workspace(&[("note.typ", "= Hi")]);

        assert_eq!(read_data(workspace.path(), "note.typ").unwrap_err(), "“note.typ” isn’t a data file Typst can read.");
    }

    #[test]
    fn nothing_outside_the_workspace() {
        let workspace = workspace(&[]);
        let outside = workspace.path().parent().unwrap().join("outside-viewer.csv");
        fs::write(&outside, "a,b\n").unwrap();

        assert!(read_data(workspace.path(), "../outside-viewer.csv").is_err());
        let _ = fs::remove_file(outside);
    }

    /// The file's name goes into Typst code: quotes in it can't break out of it.
    #[test]
    fn a_name_with_quotes_is_read_as_a_name() {
        let workspace = workspace(&[("say \"hi\".csv", "a\n")]);

        assert_eq!(read_data(workspace.path(), "say \"hi\".csv").unwrap(), rows(vec![row(&["a"])]));
    }

    /// Typst can't read a file with a backslash in its name (so a note couldn't either): it says so.
    #[test]
    fn a_name_with_a_backslash_is_explained() {
        let workspace = workspace(&[("a\\b.csv", "a\n")]);

        assert_eq!(read_data(workspace.path(), "a\\b.csv").unwrap_err(), "Path must not contain a backslash.");
    }
}

/// A CSV file's rows for the viewer's table: all of them, as bytes rather than JSON, so even a
/// big file arrives quickly. Little-endian 32-bit numbers: how many rows; how many cells each row
/// has; where each cell ends in the text (counted in UTF-16 code units, like the window counts);
/// then the text of all the cells, one after another, in UTF-8. The window decodes the text once
/// and only cuts out the cells it shows.
mod reading_a_csv_files_table {
    use super::*;
    use typei_lib::data::read_table;

    /// Reads the bytes back into rows, as the window does.
    fn decode(bytes: &[u8]) -> Vec<Vec<String>> {
        let number = |i: usize| u32::from_le_bytes(bytes[i * 4..i * 4 + 4].try_into().unwrap()) as usize;
        let rows = number(0);
        let lengths: Vec<usize> = (0..rows).map(|r| number(1 + r)).collect();
        let cells: usize = lengths.iter().sum();
        let ends: Vec<usize> = (0..cells).map(|c| number(1 + rows + c)).collect();
        let text: Vec<u16> = std::str::from_utf8(&bytes[(1 + rows + cells) * 4..]).unwrap().encode_utf16().collect();
        let mut start = 0;
        let mut cell = 0;
        lengths
            .iter()
            .map(|&length| {
                (0..length)
                    .map(|_| {
                        let end = ends[cell];
                        cell += 1;
                        let text = String::from_utf16(&text[start..end]).unwrap();
                        start = end;
                        text
                    })
                    .collect()
            })
            .collect()
    }

    fn table(file: &str, contents: &str) -> Result<Vec<Vec<String>>, String> {
        let workspace = workspace(&[(file, contents)]);
        read_table(workspace.path(), file).map(|bytes| decode(&bytes))
    }

    #[test]
    fn every_row_is_given_however_many_there_are() {
        let csv: String = (0..SHOWN_ITEMS * 3).map(|i| format!("{i},x\n")).collect();

        let rows = table("big.csv", &csv).unwrap();

        assert_eq!(rows.len(), SHOWN_ITEMS * 3);
        assert_eq!(rows[SHOWN_ITEMS * 3 - 1], ["2999", "x"]);
    }

    #[test]
    fn cells_are_as_typst_reads_them() {
        assert_eq!(
            table("a.csv", "Name,Note\n\"Smith, J.\",\"says \"\"hi\"\"\"\n,\n").unwrap(),
            [vec!["Name", "Note"], vec!["Smith, J.", "says \"hi\""], vec!["", ""]],
        );
    }

    /// Positions are counted like the window counts (UTF-16), whatever letters the cells have.
    #[test]
    fn any_letters_and_emoji() {
        assert_eq!(table("a.csv", "é,😀x\nñ,\"line\nbreak\"\n").unwrap(), [vec!["é", "😀x"], vec!["ñ", "line\nbreak"]]);
    }

    #[test]
    fn a_tsv_file_too() {
        assert_eq!(table("a.tsv", "a\tb\n").unwrap(), [vec!["a", "b"]]);
    }

    #[test]
    fn a_broken_file_is_explained() {
        assert!(table("a.csv", "a,b\n1,2,3\n").unwrap_err().to_lowercase().contains("csv"));
    }

    #[test]
    fn only_csv_and_tsv_files() {
        let workspace = workspace(&[("a.json", "[[\"a\"]]")]);

        assert_eq!(read_table(workspace.path(), "a.json").unwrap_err(), "“a.json” isn’t a CSV or TSV file.");
    }
}
