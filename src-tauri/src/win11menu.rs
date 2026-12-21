//! "Open with glyph" in the compact windows 11 explorer menu. that menu only takes entries from
//! packaged apps, so the installer ships glyph-shell.msix (scripts/make-menu-package.mjs): a sparse
//! package whose external location is the folder of glyph.exe, with the IExplorerCommand from
//! shell-ext. it is signed with glyph's own certificate, which windows has to trust machine-wide
//! (one uac prompt) before it installs the package.
#![cfg(windows)]

use std::os::windows::process::CommandExt;
use std::path::Path;

const PACKAGE: &str = "vxnsin.glyph.shell";

/// windows 11 is build 22000 and up; windows 10 would show the entry twice in its one menu
pub fn supported() -> bool {
    let out = std::process::Command::new("reg")
        .args(["query", r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion", "/v", "CurrentBuildNumber"])
        .creation_flags(0x0800_0000)
        .output();
    let text = out.map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    text.split_whitespace().last().and_then(|b| b.parse::<u32>().ok()).is_some_and(|b| b >= 22000)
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

/// makes windows trust (or forget) glyph's certificate machine-wide, with a uac prompt if needed
fn cert_script(cer: &Path, add: bool) -> String {
    let cer = cer.to_string_lossy().replace('\'', "''");
    let (test, cmd) = if add {
        ("-not (Test-Path $p)", "Import-Certificate -FilePath '$f' -CertStoreLocation Cert:\\LocalMachine\\TrustedPeople")
    } else {
        ("(Test-Path $p)", "Remove-Item '$p'")
    };
    format!(
        "$f = '{cer}'; $c = New-Object Security.Cryptography.X509Certificates.X509Certificate2 $f; \
         $p = 'Cert:\\LocalMachine\\TrustedPeople\\' + $c.Thumbprint; \
         if ({test}) {{ Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile', '-Command', \"{cmd}\" }}; \
         if ({test}) {{ throw 'the certificate was not {}' }}",
        if add { "trusted" } else { "removed" }
    )
}

/// takes the package away (so explorer lets go of the dll) but keeps the certificate, for updates
pub fn pause() -> Result<(), String> {
    powershell(&format!("Get-AppxPackage -Name {PACKAGE} | Remove-AppxPackage -ErrorAction Stop"))
}

/// adds the package for the glyph.exe that is running, or removes it. builds without the
/// package (dev, local) only get the classic menu entry.
pub fn set(enable: bool) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("no exe folder")?;
    let (msix, cer) = (dir.join("glyph-shell.msix"), dir.join("glyph-menu.cer"));
    let remove = format!("Get-AppxPackage -Name {PACKAGE} | Remove-AppxPackage -ErrorAction Stop");
    if !enable {
        powershell(&remove)?;
        return if cer.exists() { powershell(&cert_script(&cer, false)) } else { Ok(()) };
    }
    if !msix.exists() || !cer.exists() || !dir.join("glyph_shell.dll").exists() {
        return Ok(());
    }
    powershell(&cert_script(&cer, true))?;
    let q = |p: &Path| p.to_string_lossy().replace('\'', "''");
    powershell(&format!("{remove}; Add-AppxPackage -Path '{}' -ExternalLocation '{}' -ErrorAction Stop", q(&msix), q(dir)))
}

#[cfg(test)]
mod tests {
    #[test]
    fn cert_script_reads_the_certificate() {
        let cer = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("windows/menu/glyph-menu.cer");
        // checks the script parses and finds the thumbprint; the trusted-people test stays false here
        let script = super::cert_script(&cer, false).replace("Start-Process", "Write-Output");
        assert!(super::powershell(&script).is_ok());
    }
}
