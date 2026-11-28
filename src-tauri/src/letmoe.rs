/// Public catalogue and explicitly requested download-link lookups only.
/// Search/health callers never request the counter-changing reveal route.
pub fn allowed_request(url: &reqwest::Url, method: &str) -> bool {
    if method != "GET"
        || url.origin().ascii_serialization() != "https://www.letmoe.com"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return false;
    }
    let parts: Vec<_> = url.path().split('/').collect();
    let positive_id = |id: &str| {
        !id.is_empty()
            && id.len() <= 15
            && !id.starts_with('0')
            && id.bytes().all(|value| value.is_ascii_digit())
    };
    let allowed = match parts.as_slice() {
        ["", "api", "v1", "games"] => true,
        ["", "api", "v1", "games", id] => positive_id(id),
        ["", "api", "v1", "games", id, "resources"] => positive_id(id),
        ["", "api", "v1", "resources", id] => positive_id(id),
        ["", "api", "v1", "resources", id, "files" | "reveal"] => positive_id(id),
        _ => false,
    };
    allowed
        && url.query_pairs().all(|(name, value)| match name.as_ref() {
            "q" => value.len() <= 1000,
            "page" => positive_id(&value) && value.parse::<u32>().is_ok_and(|number| number <= 200),
            _ => false,
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_public_catalogue_and_download_lookups_are_allowed() {
        for path in [
            "/api/v1/games?q=CLANNAD&page=1",
            "/api/v1/games/86",
            "/api/v1/games/86/resources?page=2",
            "/api/v1/resources/32",
            "/api/v1/resources/32/files",
            "/api/v1/resources/32/reveal",
        ] {
            let url = reqwest::Url::parse(&format!("https://www.letmoe.com{path}")).unwrap();
            assert!(allowed_request(&url, "GET"), "{path}");
            assert!(!allowed_request(&url, "POST"));
        }
        for value in [
            "https://www.letmoe.com/api/v1/resources/0",
            "https://www.letmoe.com/api/v1/resources/01/files",
            "https://www.letmoe.com/api/v1/resources/1/delete",
            "https://www.letmoe.com/api/v1/users",
            "https://www.letmoe.com/api/v1/games?page=201",
            "https://www.letmoe.com/api/v1/games?token=private",
            "https://www.letmoe.com/api/v1/games?page=1.5",
            "https://www.letmoe.com/api/v1/games#fragment",
            "https://user:pass@www.letmoe.com/api/v1/games",
            "https://www.letmoe.com:444/api/v1/games",
            "https://www.letmoe.com.evil.example/api/v1/games",
            "http://www.letmoe.com/api/v1/games",
        ] {
            assert!(
                !allowed_request(&reqwest::Url::parse(value).unwrap(), "GET"),
                "{value}"
            );
        }
    }
}
