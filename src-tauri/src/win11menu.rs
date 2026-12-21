//! "Open with glyph" in the compact windows 11 explorer menu. that menu only takes entries from
//! packaged apps, so this registers an unsigned sparse package whose external location is the
//! folder of glyph.exe; the entry itself is the IExplorerCommand in shell-ext (glyph_shell.dll).
#![cfg(windows)]

use std::os::windows::process::CommandExt;
use std::path::Path;
use windows::core::{w, HSTRING};
use windows::Win32::Storage::Packaging::Appx::{AppxFactory, IAppxFactory, APPX_COMPRESSION_OPTION_NONE, APPX_PACKAGE_SETTINGS};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CreateUri, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, STGM_CREATE, STGM_WRITE, URI_CREATE_FLAGS};
use windows::Win32::UI::Shell::{SHCreateMemStream, SHCreateStreamOnFileEx};

const PACKAGE: &str = "vxnsin.glyph.shell";
const CLSID: &str = "5C1F1B7A-3E0D-4F1C-9A2B-67C1E0D4A9F3";

/// windows 11 is build 22000 and up; windows 10 would show the entry twice in its one menu
pub fn supported() -> bool {
    let out = std::process::Command::new("reg")
        .args(["query", r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion", "/v", "CurrentBuildNumber"])
        .creation_flags(0x0800_0000)
        .output();
    let text = out.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    text.split_whitespace().last().and_then(|b| b.parse::<u32>().ok()).is_some_and(|b| b >= 22000)
}

fn manifest() -> String {
    let v: Vec<&str> = env!("CARGO_PKG_VERSION").split(['.', '-']).take(3).collect();
    let version = format!("{}.0", v.join("."));
    let verb = |t: &str| format!(r#"<desktop5:ItemType Type="{t}"><desktop5:Verb Id="glyph" Clsid="{CLSID}"/></desktop5:ItemType>"#);
    format!(
        r#"<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10" xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10" xmlns:uap10="http://schemas.microsoft.com/appx/manifest/uap/windows10/10" xmlns:desktop4="http://schemas.microsoft.com/appx/manifest/desktop/windows10/4" xmlns:desktop5="http://schemas.microsoft.com/appx/manifest/desktop/windows10/5" xmlns:com="http://schemas.microsoft.com/appx/manifest/com/windows10" xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities" IgnorableNamespaces="uap uap10 desktop4 desktop5 com rescap">
  <Identity Name="{PACKAGE}" Publisher="CN=vxnsin, OID.2.25.311729368913984317654407730594956997722=1" Version="{version}" ProcessorArchitecture="neutral"/>
  <Properties>
    <DisplayName>glyph</DisplayName>
    <PublisherDisplayName>vxnsin</PublisherDisplayName>
    <Logo>logo.png</Logo>
    <uap10:AllowExternalContent>true</uap10:AllowExternalContent>
  </Properties>
  <Resources><Resource Language="en-us"/></Resources>
  <Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.22000.0" MaxVersionTested="10.0.26100.0"/></Dependencies>
  <Capabilities><rescap:Capability Name="runFullTrust"/><rescap:Capability Name="unvirtualizedResources"/></Capabilities>
  <Applications>
    <Application Id="glyph" Executable="glyph.exe" uap10:TrustLevel="mediumIL" uap10:RuntimeBehavior="win32App">
      <uap:VisualElements AppListEntry="none" DisplayName="glyph" Description="glyph" BackgroundColor="transparent" Square150x150Logo="logo.png" Square44x44Logo="logo.png"/>
      <Extensions>
        <desktop4:Extension Category="windows.fileExplorerContextMenus">
          <desktop4:FileExplorerContextMenus>{}{}{}</desktop4:FileExplorerContextMenus>
        </desktop4:Extension>
        <com:Extension Category="windows.comServer">
          <com:ComServer><com:SurrogateServer DisplayName="glyph"><com:Class Id="{CLSID}" Path="glyph_shell.dll" ThreadingModel="STA"/></com:SurrogateServer></com:ComServer>
        </com:Extension>
      </Extensions>
    </Application>
  </Applications>
</Package>
"#,
        verb("*"),
        verb("Directory"),
        verb(r"Directory\Background")
    )
}

fn pack(out: &Path) -> windows::core::Result<()> {
    const LOGO: &[u8] = include_bytes!("../icons/Square44x44Logo.png");
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let factory: IAppxFactory = CoCreateInstance(&AppxFactory, None, CLSCTX_INPROC_SERVER)?;
        let file = SHCreateStreamOnFileEx(&HSTRING::from(out.as_os_str()), (STGM_CREATE | STGM_WRITE).0, 0, true, None)?;
        let hash = CreateUri(w!("http://www.w3.org/2001/04/xmlenc#sha256"), URI_CREATE_FLAGS(0), None)?;
        let settings = APPX_PACKAGE_SETTINGS { forceZip32: true.into(), hashMethod: std::mem::ManuallyDrop::new(Some(hash)) };
        let writer = factory.CreatePackageWriter(&file, &settings);
        drop(std::mem::ManuallyDrop::into_inner(settings.hashMethod));
        let writer = writer?;
        let logo = SHCreateMemStream(Some(LOGO)).ok_or_else(windows::core::Error::from_thread)?;
        writer.AddPayloadFile(w!("logo.png"), w!("image/png"), APPX_COMPRESSION_OPTION_NONE, &logo)?;
        let m = manifest();
        let manifest = SHCreateMemStream(Some(m.as_bytes())).ok_or_else(windows::core::Error::from_thread)?;
        writer.Close(&manifest)
    }
}

fn powershell(script: &str) -> Result<(), String> {
    let out = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// adds the package for the glyph.exe that is running, or removes it
pub fn set(enable: bool) -> Result<(), String> {
    let remove = format!("Get-AppxPackage -Name {PACKAGE} | Remove-AppxPackage -ErrorAction Stop");
    if !enable {
        return powershell(&remove);
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("no exe folder")?;
    if !dir.join("glyph_shell.dll").exists() {
        return Err("glyph_shell.dll is missing next to glyph.exe".into());
    }
    let msix = std::env::temp_dir().join("glyph-shell.msix");
    pack(&msix).map_err(|e| format!("packing the explorer menu failed: {e}"))?;
    let q = |p: &Path| p.to_string_lossy().replace('\'', "''");
    let r = powershell(&format!(
        "{remove}; Add-AppxPackage -Path '{}' -ExternalLocation '{}' -AllowUnsigned -ErrorAction Stop",
        q(&msix),
        q(dir)
    ));
    let _ = std::fs::remove_file(&msix);
    r
}

