#Requires -Version 5.1
<#
.SYNOPSIS
  Install or update Proxy Router into a stable folder.

.DESCRIPTION
  Chrome / Edge do not auto-update unpacked extensions. This script keeps one stable
  installation folder (default: %LOCALAPPDATA%\ProxyRouter) and replaces the extension
  files inside it, so the extension ID and its chrome.storage.local data (proxy accounts,
  site bindings, auto-mode direct/proxy lists) are preserved. After an update, open chrome://extensions and
  click Reload on Proxy Router.

  Two update sources are supported:
    * GitHub Releases (default): the latest release zip and SHA256SUMS.txt are downloaded
      and verified.
    * An offline package: pass a local proxy-router-extension-v*.zip via -Source; put the
      SHA256SUMS.txt from the same release next to it. Missing checksum data fails closed.

.PARAMETER InstallDir
  Folder that Chrome loads with "Load unpacked". Keep it unchanged between updates.
  If you already installed the extension from another folder and want to keep its current
  data, pass that folder here for the first run; the folder path (and therefore the
  extension ID and storage) is preserved.

.PARAMETER Source
  Offline package: a local path to proxy-router-extension-v*.zip, or an HTTPS URL.
  A local package requires a sibling SHA256SUMS.txt; a URL package downloads the sibling
  SHA256SUMS.txt from the same directory. Omit to download the latest GitHub release.

.PARAMETER Proxy
  Optional HTTP(S) proxy URL used for downloads, for example http://127.0.0.1:7890.

.PARAMETER Force
  Reinstall even when the installed version is already current.

.EXAMPLE
  .\install.ps1

.EXAMPLE
  .\install.ps1 -InstallDir '.\ProxyRouter'

.EXAMPLE
  .\install.ps1 -Source '.\proxy-router-extension-v2.1.0.zip'
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'ProxyRouter'),
  [string]$Source = '',
  [string]$Proxy = '',
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$Repo = 'sorbte/proxy-router'
$UserAgent = 'proxy-router-installer'

function Invoke-ProxyDownload {
  param([Parameter(Mandatory)][string]$Uri, [Parameter(Mandatory)][string]$OutFile)
  $params = @{ Uri = $Uri; OutFile = $OutFile; UseBasicParsing = $true }
  if ($Proxy) { $params.Proxy = $Proxy }
  Invoke-WebRequest @params | Out-Null
}

function Get-ProxyJson {
  param([Parameter(Mandatory)][string]$Uri)
  $params = @{ Uri = $Uri; UseBasicParsing = $true; Headers = @{ 'User-Agent' = $UserAgent } }
  if ($Proxy) { $params.Proxy = $Proxy }
  Invoke-RestMethod @params
}

function Get-InstalledVersion {
  param([string]$Dir)
  $manifest = Join-Path $Dir 'manifest.json'
  if (-not (Test-Path -LiteralPath $manifest)) { return $null }
  try {
    return (Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).version
  } catch {
    return $null
  }
}

function Compare-Version {
  param([string]$Left, [string]$Right)
  try {
    $a = [version]$Left
    $b = [version]$Right
    if ($a -eq $b) { return 0 }
    if ($a -gt $b) { return 1 }
    return -1
  } catch {
    return [string]::CompareOrdinal($Left, $Right)
  }
}

$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("proxy-router-install-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
$zipPath = Join-Path $tempRoot 'package.zip'
$sumsPath = Join-Path $tempRoot 'SHA256SUMS.txt'
$extractDir = Join-Path $tempRoot 'extracted'

try {
  $zipUrl = ''
  $sumsUrl = ''
  $expectedVersion = ''

  if ($Source) {
    if (Test-Path -LiteralPath $Source -PathType Leaf) {
      $zipName = Split-Path -Leaf $Source
      $zipPath = Join-Path $tempRoot $zipName
      Copy-Item -LiteralPath $Source -Destination $zipPath
      $sumsSibling = Join-Path (Split-Path -Parent (Resolve-Path -LiteralPath $Source)) 'SHA256SUMS.txt'
      if (-not (Test-Path -LiteralPath $sumsSibling)) {
        throw "Offline package requires SHA256SUMS.txt next to it: $sumsSibling"
      }
      Copy-Item -LiteralPath $sumsSibling -Destination $sumsPath
      Write-Host "Offline package: $Source"
    } elseif ($Source -match '^https?://') {
      $sourceUri = [uri]$Source
      $zipName = [System.IO.Path]::GetFileName($sourceUri.AbsolutePath)
      if (-not $zipName) { throw "Cannot determine the package filename from URL: $Source" }
      $zipPath = Join-Path $tempRoot $zipName
      Write-Host "Downloading package: $Source"
      Invoke-ProxyDownload -Uri $Source -OutFile $zipPath
      $baseUrl = $Source.Substring(0, $Source.LastIndexOf('/') + 1)
      Write-Host 'Downloading required SHA256SUMS.txt ...'
      Invoke-ProxyDownload -Uri ($baseUrl + 'SHA256SUMS.txt') -OutFile $sumsPath
    } else {
      throw "-Source must be an existing .zip file or an http(s) URL. Got: $Source"
    }
  } else {
    Write-Host "Fetching the latest release from github.com/$Repo ..."
    $release = Get-ProxyJson -Uri "https://api.github.com/repos/$Repo/releases/latest"
    $zipAsset = $release.assets | Where-Object { $_.name -match '^proxy-router-extension-v.+\.zip$' } | Select-Object -First 1
    if (-not $zipAsset) { throw 'The latest release has no proxy-router-extension-*.zip asset.' }
    $sumsAsset = $release.assets | Where-Object { $_.name -eq 'SHA256SUMS.txt' } | Select-Object -First 1
    $expectedVersion = ([string]$release.tag_name).TrimStart('v')
    $zipUrl = $zipAsset.browser_download_url
    if (-not $sumsAsset) {
      throw 'The latest release has no SHA256SUMS.txt asset; refusing to install without checksum verification.'
    }
    $sumsUrl = $sumsAsset.browser_download_url
    Write-Host "Latest release: v$expectedVersion"
    Write-Host "Downloading: $($zipAsset.name)"
    Invoke-ProxyDownload -Uri $zipUrl -OutFile $zipPath
    Invoke-ProxyDownload -Uri $sumsUrl -OutFile $sumsPath
  }

  if (-not (Test-Path -LiteralPath $zipPath)) { throw 'The package was not downloaded.' }
  if (-not (Test-Path -LiteralPath $sumsPath)) {
    throw 'SHA256SUMS.txt is required; refusing to install without checksum verification.'
  }

  $zipName = Split-Path -Leaf $zipPath
  $expectedHash = $null
  foreach ($line in Get-Content -LiteralPath $sumsPath) {
    $trimmed = $line.Trim()
    if (-not $trimmed) { continue }
    $parts = $trimmed -split '\s+', 2
    if ($parts.Count -eq 2 -and (Split-Path -Leaf $parts[1].TrimStart('*')) -eq $zipName) {
      $expectedHash = $parts[0]
      break
    }
  }
  if (-not $expectedHash) {
    throw "SHA256SUMS.txt has no entry for $zipName; refusing to install."
  }
  if ($expectedHash -notmatch '^[0-9a-fA-F]{64}$') {
    throw "SHA256SUMS.txt has an invalid hash for $zipName."
  }
  $actualHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash
  if ($actualHash -ne $expectedHash) {
    throw "SHA256 mismatch: expected $expectedHash, got $actualHash"
  }
  Write-Host 'SHA256 verified.'

  Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force
  $newManifestPath = Join-Path $extractDir 'manifest.json'
  if (-not (Test-Path -LiteralPath $newManifestPath)) {
    throw 'The package does not contain manifest.json at its root.'
  }
  $newManifest = Get-Content -LiteralPath $newManifestPath -Raw | ConvertFrom-Json
  $newVersion = [string]$newManifest.version
  if ($expectedVersion -and $newVersion -ne $expectedVersion) {
    throw "Release tag v$expectedVersion does not match manifest version $newVersion."
  }

  $currentVersion = Get-InstalledVersion -Dir $InstallDir
  if ($currentVersion -and -not $Force) {
    $comparison = Compare-Version -Left $currentVersion -Right $newVersion
    if ($comparison -eq 0) {
      Write-Host "Proxy Router v$currentVersion is already installed in $InstallDir."
      Write-Host 'Open chrome://extensions and click Reload to make sure the latest files are loaded.'
      return
    }
    if ($comparison -gt 0) {
      throw "Installed version v$currentVersion is newer than the package v$newVersion. Use -Force to downgrade."
    }
    Write-Host "Updating Proxy Router: v$currentVersion -> v$newVersion"
  } elseif (-not $currentVersion) {
    Write-Host "Installing Proxy Router v$newVersion into $InstallDir"
  } else {
    Write-Host "Reinstalling Proxy Router v$newVersion into $InstallDir"
  }

  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  Get-ChildItem -LiteralPath $InstallDir -Force | Remove-Item -Recurse -Force
  Copy-Item -Path (Join-Path $extractDir '*') -Destination $InstallDir -Recurse -Force

  Write-Host ''
  Write-Host "Proxy Router v$newVersion is in $InstallDir"
  Write-Host ''
  Write-Host 'Next step:'
  if ($currentVersion) {
    Write-Host '  Open chrome://extensions (Edge: edge://extensions) and click Reload on Proxy Router.'
    Write-Host '  Do not remove/uninstall the extension: uninstalling clears its local settings.'
  } else {
    Write-Host '  Open chrome://extensions (Edge: edge://extensions), enable Developer mode,'
    Write-Host '  click "Load unpacked" and select:'
    Write-Host "    $InstallDir"
    Write-Host '  Future updates keep this same folder, so accounts, site bindings and rules survive.'
  }
} finally {
  if (Test-Path -LiteralPath $tempRoot) { Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue }
}
