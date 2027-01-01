//! The menu bar of macOS. It is the default one of Tauri in the language of the app, and it can check for
//! updates.

use tauri::menu::{
    AboutMetadata, HELP_SUBMENU_ID, Menu, MenuItem, PredefinedMenuItem as Item, Submenu, WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Wry};

use crate::language::Language;

pub const CHECK_UPDATE: &str = "check-update";

pub fn show(tauri: &AppHandle, language: Language) -> tauri::Result<()> {
    tauri.set_menu(build(tauri, language)?)?;
    Ok(())
}

fn build(tauri: &AppHandle, language: Language) -> tauri::Result<Menu<Wry>> {
    let text = |ja, en| language.pick(ja, en);
    let app = tauri.package_info();
    let about = AboutMetadata {
        name: Some(app.name.clone()),
        version: Some(app.version.to_string()),
        ..Default::default()
    };
    let line = || Item::separator(tauri);
    let app_menu = Submenu::with_items(
        tauri,
        &app.name,
        true,
        &[
            &Item::about(
                tauri,
                Some(text("Artifact Share Meetings について", "About Artifact Share Meetings")),
                Some(about),
            )?,
            &MenuItem::with_id(
                tauri,
                CHECK_UPDATE,
                text("更新を確認…", "Check for Updates…"),
                true,
                None::<&str>,
            )?,
            &line()?,
            &Item::services(tauri, Some(text("サービス", "Services")))?,
            &line()?,
            &Item::hide(tauri, Some(text("Artifact Share Meetings を隠す", "Hide Artifact Share Meetings")))?,
            &Item::hide_others(tauri, Some(text("ほかを隠す", "Hide Others")))?,
            &line()?,
            &Item::quit(tauri, Some(text("Artifact Share Meetings を終了", "Quit Artifact Share Meetings")))?,
        ],
    )?;
    let close = || Item::close_window(tauri, Some(text("ウインドウを閉じる", "Close Window")));
    let file = Submenu::with_items(tauri, text("ファイル", "File"), true, &[&close()?])?;
    let edit = Submenu::with_items(
        tauri,
        text("編集", "Edit"),
        true,
        &[
            &Item::undo(tauri, Some(text("取り消す", "Undo")))?,
            &Item::redo(tauri, Some(text("やり直す", "Redo")))?,
            &line()?,
            &Item::cut(tauri, Some(text("カット", "Cut")))?,
            &Item::copy(tauri, Some(text("コピー", "Copy")))?,
            &Item::paste(tauri, Some(text("ペースト", "Paste")))?,
            &Item::select_all(tauri, Some(text("すべてを選択", "Select All")))?,
        ],
    )?;
    let full_screen = Item::fullscreen(tauri, Some(text("フルスクリーンにする", "Enter Full Screen")))?;
    let view = Submenu::with_items(tauri, text("表示", "View"), true, &[&full_screen])?;
    let window = Submenu::with_id_and_items(
        tauri,
        WINDOW_SUBMENU_ID,
        text("ウインドウ", "Window"),
        true,
        &[
            &Item::minimize(tauri, Some(text("しまう", "Minimize")))?,
            &Item::maximize(tauri, Some(text("拡大／縮小", "Zoom")))?,
            &line()?,
            &close()?,
        ],
    )?;
    let help = Submenu::with_id(tauri, HELP_SUBMENU_ID, text("ヘルプ", "Help"), true)?;
    Menu::with_items(tauri, &[&app_menu, &file, &edit, &view, &window, &help])
}
