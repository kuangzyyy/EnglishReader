use lopdf::{Document, Object, ObjectId, dictionary};
use tempfile::NamedTempFile;

use super::{PdfExport, print_error};
use crate::error::AppError;

fn inherited(doc: &Document, mut from: ObjectId, key: &[u8]) -> lopdf::Result<Option<Object>> {
    for _ in 0..64 {
        let entry = doc.get_dictionary(from)?;
        if let Ok(value) = entry.get(key) {
            return Ok(Some(value.clone()));
        }
        let Ok(parent) = entry.get(b"Parent").and_then(Object::as_reference) else {
            return Ok(None);
        };
        from = parent;
    }
    Ok(None)
}

pub fn save(export: PdfExport) -> Result<(), AppError> {
    let parent = export
        .target
        .parent()
        .ok_or(AppError::Vocabulary("vocabulary_export"))?;
    let mut temporary = NamedTempFile::new_in(parent)?;
    if export.next == 1 {
        std::io::copy(
            &mut std::fs::File::open(export.files.path().join("0.pdf"))?,
            temporary.as_file_mut(),
        )?;
    } else {
        let mut result = Document::with_version("1.7");
        let root = result.new_object_id();
        let tree = result.new_object_id();
        let mut pages = Vec::new();
        for part in 0..export.next {
            let mut doc = Document::load(export.files.path().join(format!("{part}.pdf")))
                .map_err(print_error)?;
            doc.renumber_objects_with(result.max_id + 1);
            result.max_id = doc.max_id;
            for (_, id) in doc.get_pages() {
                let media = doc.get_dictionary(id).map_err(print_error)?;
                let mut leaf = media.clone();
                for key in [b"Resources".as_slice(), b"MediaBox", b"CropBox", b"Rotate"] {
                    if !leaf.has(key)
                        && let Some(value) = inherited(&doc, id, key).map_err(print_error)?
                    {
                        leaf.set(key, value);
                    }
                }
                leaf.set("Parent", tree);
                leaf.remove(b"StructParents");
                doc.objects.insert(id, leaf.into());
                pages.push(Object::Reference(id));
            }
            result.objects.extend(doc.objects);
        }
        if pages.is_empty() {
            return Err(AppError::Vocabulary("vocabulary_empty"));
        }
        result.objects.insert(tree, dictionary! {
            "Type" => "Pages", "Count" => i64::try_from(pages.len()).map_err(print_error)?, "Kids" => pages
        }.into());
        result.objects.insert(
            root,
            dictionary! { "Type" => "Catalog", "Pages" => tree }.into(),
        );
        result.trailer.set("Root", root);
        result.prune_objects();
        result
            .save_to(temporary.as_file_mut())
            .map_err(print_error)?;
    }
    temporary.as_file().sync_all()?;
    temporary
        .persist(export.target)
        .map_err(|error| AppError::File(error.error))?;
    Ok(())
}
