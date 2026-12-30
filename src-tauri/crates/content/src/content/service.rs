use super::{
    parse_content_source_and_id, AtLauncherClient, ContentError, ContentSearchQuery,
    ContentSearchResult, CurseForgeClient, FtbClient, ModrinthClient, TechnicClient,
    UnifiedContentDetails, UnifiedContentItem,
};

fn merge_provider_results(
    modrinth: Vec<UnifiedContentItem>,
    curseforge: Vec<UnifiedContentItem>,
    sort: Option<&str>,
) -> Vec<UnifiedContentItem> {
    let mut combined = Vec::with_capacity(modrinth.len() + curseforge.len());

    if matches!(sort, Some("relevance" | "newest")) {
        let mut modrinth = modrinth.into_iter();
        let mut curseforge = curseforge.into_iter();

        loop {
            let first = modrinth.next();
            let second = curseforge.next();
            if first.is_none() && second.is_none() {
                break;
            }
            combined.extend(first);
            combined.extend(second);
        }
        return combined;
    }

    combined.extend(modrinth);
    combined.extend(curseforge);

    if matches!(sort, Some("updated" | "recent")) {
        combined.sort_by(|a, b| b.date_modified.cmp(&a.date_modified));
    } else {
        combined.sort_by_key(|item| std::cmp::Reverse(item.downloads));
    }

    combined
}

pub struct ContentSearchRequest {
    pub source: String,
    pub project_type: String,
    pub query: Option<String>,
    pub game_version: Option<String>,
    pub loader: Option<String>,
    pub sort: Option<String>,
    pub page: u32,
    pub page_size: u32,
}

pub struct ContentService {
    modrinth: ModrinthClient,
    curseforge: CurseForgeClient,
    ftb: FtbClient,
    technic: TechnicClient,
    atlauncher: AtLauncherClient,
}

impl ContentService {
    pub fn new(client: reqwest::Client) -> Self {
        Self::with_all_providers(
            ModrinthClient::with_endpoint(client.clone(), super::modrinth::DEFAULT_MODRINTH_BASE),
            CurseForgeClient::with_endpoint(
                client.clone(),
                super::curseforge::DEFAULT_CURSEFORGE_BASE,
                ingot_artifacts::sources::CURSEFORGE_API_KEY.unwrap_or_default(),
            ),
            FtbClient::with_endpoint(client.clone(), super::ftb::DEFAULT_FTB_BASE),
            TechnicClient::with_endpoint(client.clone(), super::technic::DEFAULT_TECHNIC_BASE),
            AtLauncherClient::with_endpoint(client, super::atlauncher::DEFAULT_ATLAUNCHER_BASE),
        )
    }

    #[cfg(test)]
    pub(crate) fn with_providers(modrinth: ModrinthClient, curseforge: CurseForgeClient) -> Self {
        let client = reqwest::Client::new();
        Self::with_all_providers(
            modrinth,
            curseforge,
            FtbClient::with_endpoint(client.clone(), super::ftb::DEFAULT_FTB_BASE),
            TechnicClient::with_endpoint(client.clone(), super::technic::DEFAULT_TECHNIC_BASE),
            AtLauncherClient::with_endpoint(client, super::atlauncher::DEFAULT_ATLAUNCHER_BASE),
        )
    }

    pub fn with_all_providers(
        modrinth: ModrinthClient,
        curseforge: CurseForgeClient,
        ftb: FtbClient,
        technic: TechnicClient,
        atlauncher: AtLauncherClient,
    ) -> Self {
        Self {
            modrinth,
            curseforge,
            ftb,
            technic,
            atlauncher,
        }
    }

    /// Combined search requires both providers: the current response has no partial-result status.
    pub async fn search_content(
        &self,
        request: ContentSearchRequest,
    ) -> Result<ContentSearchResult, ContentError> {
        let ContentSearchRequest {
            source,
            project_type,
            query,
            game_version,
            loader,
            sort,
            page,
            page_size,
        } = request;
        let offset = page
            .checked_mul(page_size)
            .ok_or(ContentError::InvalidPagination)?;
        let src_clean = source.trim().to_lowercase();

        let is_bedrock = loader
            .as_deref()
            .map(|l| l.eq_ignore_ascii_case("bedrock"))
            .unwrap_or(false)
            || project_type.eq_ignore_ascii_case("bedrock")
            || project_type.eq_ignore_ascii_case("addon")
            || project_type.eq_ignore_ascii_case("addons")
            || project_type.eq_ignore_ascii_case("behaviorpack");

        let search_query = ContentSearchQuery {
            project_type: &project_type,
            query: query.as_deref(),
            game_version: game_version.as_deref(),
            loader: loader.as_deref(),
            sort: sort.as_deref(),
            offset,
            limit: page_size,
        };

        if src_clean == "ftb" {
            return self.ftb.search(&search_query).await;
        }

        if src_clean == "technic" {
            return self.technic.search(&search_query).await;
        }

        if src_clean == "atlauncher" || src_clean == "atl" {
            return self.atlauncher.search(&search_query).await;
        }

        if (src_clean == "all" || src_clean.is_empty())
            && search_query
                .query
                .and_then(super::technic::extract_technic_slug_from_query)
                .is_some()
        {
            return self.technic.search(&search_query).await;
        }

        if is_bedrock || src_clean == "curseforge" {
            return self.curseforge.search(&search_query).await;
        }

        if src_clean == "modrinth" {
            return self.modrinth.search(&search_query).await;
        }

        // "all": query both in parallel
        let mut mr_query = search_query.clone();
        mr_query.offset = offset / 2;
        let mut cf_query = search_query;
        cf_query.offset = offset / 2;

        let (res_mr, res_cf) = tokio::join!(
            self.modrinth.search(&mr_query),
            self.curseforge.search(&cf_query)
        );

        let mut total_hits = 0;

        let (mr, cf) = match (res_mr, res_cf) {
            (Ok(mr), Ok(cf)) => (mr, cf),
            (Err(modrinth), Err(curseforge)) => {
                return Err(ContentError::ProvidersUnavailable {
                    modrinth: Box::new(modrinth),
                    curseforge: Box::new(curseforge),
                })
            }
            (Err(source), _) => {
                return Err(ContentError::Provider {
                    provider: "modrinth",
                    source: Box::new(source),
                })
            }
            (_, Err(source)) => {
                return Err(ContentError::Provider {
                    provider: "curseforge",
                    source: Box::new(source),
                })
            }
        };
        total_hits += mr.total_hits;
        total_hits += cf.total_hits;

        let mut combined_items = merge_provider_results(mr.items, cf.items, sort.as_deref());
        combined_items.truncate(page_size as usize);

        Ok(ContentSearchResult {
            items: combined_items,
            total_hits,
            offset,
            limit: page_size,
        })
    }

    /// Retrieves comprehensive details and version history for a project.
    pub async fn get_content_details(
        &self,
        source: &str,
        project_id: &str,
    ) -> Result<UnifiedContentDetails, ContentError> {
        let (detected_source, clean_id) = parse_content_source_and_id(source, project_id);
        let src = detected_source.to_lowercase();

        if src == "modrinth" {
            self.modrinth.get_details(clean_id).await
        } else if src == "curseforge" {
            self.curseforge.get_details(clean_id).await
        } else if src == "ftb" {
            self.ftb.get_details(clean_id).await
        } else if src == "technic" {
            self.technic.get_details(clean_id).await
        } else if src == "atlauncher" || src == "atl" {
            self.atlauncher.get_details(clean_id).await
        } else {
            Err(ContentError::UnknownSource(source.to_string()))
        }
    }
}

#[cfg(test)]
mod merge_tests {
    use super::{merge_provider_results, UnifiedContentItem};

    fn item(id: &str, downloads: u64, date: &str) -> UnifiedContentItem {
        UnifiedContentItem {
            id: id.into(),
            source: String::new(),
            project_type: String::new(),
            slug: String::new(),
            title: String::new(),
            description: String::new(),
            author: String::new(),
            icon_url: None,
            downloads,
            follows: None,
            categories: Vec::new(),
            latest_version: None,
            game_versions: Vec::new(),
            loaders: Vec::new(),
            website_url: None,
            date_modified: Some(date.into()),
        }
    }

    #[test]
    fn combined_search_respects_selected_order() {
        let modrinth = vec![item("mr", 100, "2024-01-01")];
        let curseforge = vec![item("cf", 1, "2025-01-01")];
        let downloads =
            merge_provider_results(modrinth.clone(), curseforge.clone(), Some("downloads"));
        let updated = merge_provider_results(modrinth.clone(), curseforge.clone(), Some("updated"));

        assert_eq!(downloads[0].id, "mr");
        assert_eq!(updated[0].id, "cf");

        let ranked = merge_provider_results(
            vec![item("mr1", 1, ""), item("mr2", 100, "")],
            vec![item("cf1", 50, ""), item("cf2", 2, "")],
            Some("relevance"),
        );
        let ids: Vec<_> = ranked.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(ids, ["mr1", "cf1", "mr2", "cf2"]);
    }
}
