# What this computer is, and a screen as large as a laptop's where that can be set (the windows of the
# tests are up to 1280 wide). Nothing here is needed for the rest to go on.
$ErrorActionPreference = 'Continue'
$os = Get-CimInstance Win32_OperatingSystem
"$($os.Caption), version $($os.Version)"
$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
"administrator rights: $($me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))"
"session $((Get-Process -Id $PID).SessionId) (0 has no desktop anyone could see), interactive: $([Environment]::UserInteractive)"
if (Get-Command Set-DisplayResolution -ErrorAction SilentlyContinue) {
  try { Set-DisplayResolution -Width 1920 -Height 1080 -Force -ErrorAction Stop | Out-Null } catch { "the screen could not be made larger: $_" }
}
Add-Type -AssemblyName System.Windows.Forms
"screen: $([System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Size)"
exit 0
