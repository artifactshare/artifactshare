//! The language of the app: the one that the user chose, or else that of this PC.

use std::path::PathBuf;

use anyhow::Result;
use meeting_recorder::folder::write_whole;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    Ja,
    En,
}

impl Language {
    fn of(locale: Option<&str>) -> Self {
        match locale {
            Some(locale) if locale.starts_with("ja") => Self::Ja,
            _ => Self::En,
        }
    }

    pub fn pick<T>(self, ja: T, en: T) -> T {
        match self {
            Self::Ja => ja,
            Self::En => en,
        }
    }
}

pub struct Choice(pub PathBuf);

impl Choice {
    pub fn now(&self) -> Language {
        std::fs::read(&self.0)
            .ok()
            .and_then(|chosen| serde_json::from_slice(&chosen).ok())
            .unwrap_or_else(|| Language::of(sys_locale::get_locale().as_deref()))
    }

    pub fn choose(&self, language: Language) -> Result<()> {
        write_whole(&self.0, &serde_json::to_vec(&language)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_choice_is_kept_and_a_pc_in_another_language_gets_english() {
        let file = std::env::temp_dir().join(format!("language-{}.json", uuid::Uuid::new_v4()));
        let choice = Choice(file.clone());
        for language in [Language::Ja, Language::En] {
            choice.choose(language).unwrap();
            assert_eq!(choice.now(), language);
        }
        std::fs::remove_file(file).unwrap();
        let of = |locale| Language::of(Some(locale));
        assert_eq!((of("ja-JP"), of("ja"), of("de-DE")), (Language::Ja, Language::Ja, Language::En));
        assert_eq!(Language::of(None), Language::En);
    }
}
