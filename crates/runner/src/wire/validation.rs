use serde::Deserialize;

pub(super) fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

pub fn valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|uuid| {
        uuid.get_version_num() == 7
            && uuid.get_variant() == uuid::Variant::RFC4122
            && uuid.hyphenated().to_string().eq_ignore_ascii_case(id)
    })
}

pub fn valid_sha(sha: &str) -> bool {
    matches!(sha.len(), 40 | 64)
        && sha
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(super) fn id<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = String::deserialize(deserializer)?;
    if valid_id(&value) {
        Ok(value)
    } else {
        Err(serde::de::Error::custom("expected a UUIDv7"))
    }
}

pub(super) fn optional_uuid_v7<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    id(deserializer).map(Some)
}

pub(super) fn cleanup_ids<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<String>, D::Error> {
    let values = Vec::<String>::deserialize(deserializer)?;
    if values.iter().all(|id| valid_id(id)) {
        Ok(values)
    } else {
        Err(serde::de::Error::custom("expected UUIDv7 values"))
    }
}

pub(super) fn attachment_ids<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Vec<String>>, D::Error> {
    let values = cleanup_ids(deserializer)?;
    let unique: std::collections::HashSet<_> =
        values.iter().map(|id| id.to_ascii_lowercase()).collect();
    if values.len() <= 16 && unique.len() == values.len() {
        Ok(Some(values))
    } else {
        Err(serde::de::Error::custom(
            "expected at most 16 distinct attachment IDs",
        ))
    }
}

pub(super) fn cursor<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    let value = u32::deserialize(deserializer)?;
    if value <= i32::MAX as u32 {
        Ok(value)
    } else {
        Err(serde::de::Error::custom(
            "event cursor exceeds the supported range",
        ))
    }
}

pub(super) fn literal_bool<'de, D: serde::Deserializer<'de>, const EXPECTED: bool>(
    deserializer: D,
) -> Result<bool, D::Error> {
    let value = bool::deserialize(deserializer)?;
    if value == EXPECTED {
        Ok(value)
    } else {
        Err(serde::de::Error::custom("unexpected boolean value"))
    }
}

pub(super) fn optional_enabled<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<bool>, D::Error> {
    literal_bool::<D, true>(deserializer).map(Some)
}

pub(super) fn sha<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let value = String::deserialize(deserializer)?;
    if valid_sha(&value) {
        Ok(value)
    } else {
        Err(serde::de::Error::custom("expected a Git commit SHA"))
    }
}

pub(super) fn optional_sha<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    sha(deserializer).map(Some)
}

pub(super) fn nullable_sha<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    match Option::<String>::deserialize(deserializer)? {
        None => Ok(None),
        Some(value) if valid_sha(&value) => Ok(Some(value)),
        Some(_) => Err(serde::de::Error::custom(
            "expected a Git commit SHA or null",
        )),
    }
}

pub(super) fn nullable_text<'de, D: serde::Deserializer<'de>, const MAX: usize>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    match Option::<String>::deserialize(deserializer)? {
        None => Ok(None),
        Some(value) => {
            let trimmed = value.trim();
            if !trimmed.is_empty() && trimmed.encode_utf16().count() <= MAX {
                Ok(Some(trimmed.to_owned()))
            } else {
                Err(serde::de::Error::custom("invalid string length"))
            }
        }
    }
}

pub(super) fn text<'de, D: serde::Deserializer<'de>, const MAX: usize>(
    deserializer: D,
) -> Result<String, D::Error> {
    let text = String::deserialize(deserializer)?;
    let text = text.trim();
    if !text.is_empty() && text.encode_utf16().count() <= MAX {
        Ok(text.to_owned())
    } else {
        Err(serde::de::Error::custom("invalid string length"))
    }
}

pub(super) fn optional_text<'de, D: serde::Deserializer<'de>, const MAX: usize>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    text::<D, MAX>(deserializer).map(Some)
}
