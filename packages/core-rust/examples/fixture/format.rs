pub fn format_source(
    text: String,
    path: Option<String>,
    check: Option<bool>,
) -> Result<(Vec<String>, Option<String>), &'static str> {
    if path.as_deref() == Some("refuse") {
        return Err("Refused.");
    }
    let formatted = text.replace('\t', "  ");
    let include_text = path.is_none() && !check.unwrap_or_default();
    let changed = if formatted == text {
        Vec::new()
    } else {
        vec![path.unwrap_or_else(|| "-".into())]
    };
    Ok((changed, include_text.then_some(formatted)))
}
