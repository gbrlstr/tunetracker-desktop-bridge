$ErrorActionPreference = "SilentlyContinue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null

$asStreamMethod = ([System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsStream' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IRandomAccessStream'
})[0]

function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

$rawAllowed = if ($env:BRIDGE_ALLOWED_SOURCES) { $env:BRIDGE_ALLOWED_SOURCES } else { "Spotify,YouTube Music,YouTube" }
$allowedSources = @($rawAllowed -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($allowedSources.Count -eq 0) {
  $allowedSources = @("Spotify", "YouTube Music", "YouTube")
}

$blockedSitePattern = "twitch|kick|netflix|prime video|disney\+|instagram|tiktok|facebook|twitter|whatsapp|discord|reddit"

function Get-BrowserWindowTitles {
  $titles = @()
  try {
    $procs = Get-Process -Name brave, chrome, msedge, firefox, opera -ErrorAction SilentlyContinue
    foreach ($proc in $procs) {
      if ($proc.MainWindowTitle) {
        $titles += [string]$proc.MainWindowTitle
      }
    }
  } catch {
    # Ignore process inspection errors
  }
  return $titles
}

function Find-MatchingBrowserWindowTitle($title, $artist, $browserTitles) {
  foreach ($winTitle in $browserTitles) {
    if ($title -and $title.Length -ge 3 -and $winTitle.IndexOf($title, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
      return $winTitle
    }
    if ($artist -and $artist.Length -ge 3 -and $winTitle.IndexOf($artist, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
      return $winTitle
    }
  }
  return $null
}

function Classify-Session($session, $props, $durationMs, $browserTitles) {
  $appId = ([string]$session.SourceAppUserModelId).ToLower()
  if (-not $appId) { return $null }

  # Native / official PWA matches (deterministic priority)
  if ($appId -match "spotify") {
    return @{ Source = "Spotify"; Priority = 1 }
  }
  if ($appId -match "youtube.?music|cinhimbnkkaeohfgghhklpknlkffjgod") {
    return @{ Source = "YouTube Music"; Priority = 2 }
  }
  if ($appId -match "agimnkijcaahngcdmfeangaknmldooml") {
    return @{ Source = "YouTube"; Priority = 3 }
  }

  # Browser sessions
  $isBrowser = $appId -match "brave|chrome|msedge|edge|firefox|opera"
  if (-not $isBrowser) { return $null }

  $title = [string]$props.Title
  $artist = [string]$props.Artist
  $album = [string]$props.AlbumTitle
  $matchedWin = Find-MatchingBrowserWindowTitle $title $artist $browserTitles

  if ($matchedWin) {
    if ($matchedWin -match "spotify") {
      return @{ Source = "Spotify"; Priority = 1 }
    }
    if ($matchedWin -match $blockedSitePattern) {
      return $null
    }
  }

  if ($album -and $durationMs -gt 0) {
    return @{ Source = "YouTube Music"; Priority = 2 }
  }

  if ($durationMs -gt 0 -and $durationMs -le 7200000) {
    return @{ Source = "YouTube"; Priority = 3 }
  }

  return $null
}

function Read-ThumbnailDataUrl($thumbRef) {
  if ($null -eq $thumbRef -or $null -eq $asStreamMethod) { return $null }
  $netStream = $null
  $ms = $null
  $img = $null
  $bmp = $null
  $g = $null
  $outMs = $null
  try {
    $winrtStream = Await ($thumbRef.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    if ($null -eq $winrtStream) { return $null }

    $netStream = $asStreamMethod.Invoke($null, @($winrtStream))
    if ($null -eq $netStream) { return $null }

    $ms = New-Object System.IO.MemoryStream
    $netStream.CopyTo($ms)
    if ($ms.Length -eq 0 -or $ms.Length -gt 5242880) { return $null }

    $ms.Position = 0
    $img = [System.Drawing.Image]::FromStream($ms)

    $maxDim = 300
    $maxSide = [Math]::Max($img.Width, $img.Height)
    $ratio = if ($maxSide -gt 0) { [Math]::Min(1.0, $maxDim / [double]$maxSide) } else { 1.0 }
    $w = [int][Math]::Max(1, [Math]::Round($img.Width * $ratio))
    $h = [int][Math]::Max(1, [Math]::Round($img.Height * $ratio))

    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($img, 0, 0, $w, $h)

    $outMs = New-Object System.IO.MemoryStream
    $bmp.Save($outMs, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    $b64 = [Convert]::ToBase64String($outMs.ToArray())
    return "data:image/jpeg;base64,$b64"
  } catch {
    return $null
  } finally {
    if ($null -ne $g) { $g.Dispose() }
    if ($null -ne $bmp) { $bmp.Dispose() }
    if ($null -ne $img) { $img.Dispose() }
    if ($null -ne $outMs) { $outMs.Dispose() }
    if ($null -ne $ms) { $ms.Dispose() }
    if ($null -ne $netStream) { $netStream.Dispose() }
  }
}

$manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

$lastSignature = ""
$lastTrackKey = ""
$cachedThumb = $null
$lastPlayingSource = $null
$lastPlayingWasBrowser = $false
$lastEmittedProgressMs = $null
$lastEmittedAtUtc = $null

while ($true) {
  try {
    $sessions = $manager.GetSessions()
    $hasBrowserSession = $false
    foreach ($s in $sessions) {
      if (([string]$s.SourceAppUserModelId).ToLower() -match "brave|chrome|msedge|edge|firefox|opera") {
        $hasBrowserSession = $true
        break
      }
    }
    $browserTitles = if ($hasBrowserSession) { Get-BrowserWindowTitles } else { @() }
    $candidates = @()
    $sawBlockedBrowserSession = $false

    foreach ($session in $sessions) {
      try {
        $appIdLower = ([string]$session.SourceAppUserModelId).ToLower()
        $isBrowserSession = $appIdLower -match "brave|chrome|msedge|edge|firefox|opera"

        $playback = $session.GetPlaybackInfo()
        $status = if ($playback.PlaybackStatus.ToString() -eq "Playing") { "playing" } else { "paused" }
        $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $title = [string]$props.Title
        $artist = [string]$props.Artist
        if (-not $title -and -not $artist) { continue }

        $timeline = $session.GetTimelineProperties()
        $progressMs = $null
        $durationMs = 0
        if ($null -ne $timeline -and $timeline.EndTime.TotalMilliseconds -gt 0) {
          $durationMs = [int][Math]::Round($timeline.EndTime.TotalMilliseconds)
          $rawPosMs = [Math]::Max(0, $timeline.Position.TotalMilliseconds)
          if ($status -eq "playing" -and $timeline.LastUpdatedTime.Year -gt 2000) {
            $elapsedMs = ([DateTimeOffset]::UtcNow - $timeline.LastUpdatedTime).TotalMilliseconds
            if ($elapsedMs -gt 0) {
              $rawPosMs += $elapsedMs
            }
          }
          $clampedPosMs = [Math]::Min([double]$durationMs, [Math]::Max(0.0, $rawPosMs))
          $progressMs = [int][Math]::Round($clampedPosMs)
        }

        $cls = Classify-Session $session $props $durationMs $browserTitles
        if ($null -eq $cls) {
          if ($isBrowserSession) {
            $sawBlockedBrowserSession = $true
          }
          continue
        }
        if ($allowedSources -notcontains $cls.Source) { continue }

        $candidates += [PSCustomObject]@{
          Props      = $props
          Title      = $title
          Artist     = $artist
          TrackKey   = "$artist|$title"
          Status     = $status
          Source     = $cls.Source
          Priority   = [int]$cls.Priority
          IsBrowser  = $isBrowserSession
          ProgressMs = $progressMs
          DurationMs = if ($durationMs -gt 0) { $durationMs } else { $null }
        }
      } catch {
        # Ignore individual session read failures
      }
    }

    if ($candidates.Count -gt 0) {
      $playingCandidates = @($candidates | Where-Object { $_.Status -eq "playing" })
      $pool = if ($playingCandidates.Count -gt 0) { $playingCandidates } else { $candidates }

      $selected = $pool | Sort-Object `
        @{ Expression = { $_.Priority }; Ascending = $true }, `
        @{ Expression = { if ($_.TrackKey -eq $lastTrackKey) { 0 } else { 1 } }; Ascending = $true } |
        Select-Object -First 1

      if ($null -ne $selected) {
        if ($selected.Status -eq "paused" -and $lastPlayingWasBrowser -and $sawBlockedBrowserSession -and $selected.Source -ne $lastPlayingSource) {
          Start-Sleep -Milliseconds 1000
          continue
        }

        if ($selected.TrackKey -ne $lastTrackKey) {
          $cachedThumb = $null
          $lastTrackKey = $selected.TrackKey
        }

        if (-not $cachedThumb -and $null -ne $selected.Props.Thumbnail) {
          $cachedThumb = Read-ThumbnailDataUrl $selected.Props.Thumbnail
        }

        $signature = "$($selected.TrackKey)|$($selected.Status)|$($selected.Source)|$([bool]$cachedThumb)"

        $seekDetected = $false
        if (
          $signature -eq $lastSignature -and
          $selected.Status -eq "playing" -and
          $null -ne $selected.ProgressMs -and
          $null -ne $lastEmittedProgressMs -and
          $null -ne $lastEmittedAtUtc
        ) {
          $expectedMs = $lastEmittedProgressMs + ([DateTimeOffset]::UtcNow - $lastEmittedAtUtc).TotalMilliseconds
          if ([Math]::Abs($selected.ProgressMs - $expectedMs) -gt 3000) {
            $seekDetected = $true
          }
        }

        if ($signature -ne $lastSignature -or $seekDetected) {
          $lastSignature = $signature
          $lastEmittedProgressMs = $selected.ProgressMs
          $lastEmittedAtUtc = [DateTimeOffset]::UtcNow

          if ($selected.Status -eq "playing") {
            $lastPlayingSource = $selected.Source
            $lastPlayingWasBrowser = ($selected.IsBrowser -eq $true)
          } elseif ($selected.Status -eq "paused" -and $selected.Source -eq $lastPlayingSource) {
            $lastPlayingSource = $null
            $lastPlayingWasBrowser = $false
          }

          $payload = @{
            music_name  = $selected.Title
            artist_name = $selected.Artist
            event_type  = $selected.Status
            source      = $selected.Source
            image_url   = $cachedThumb
            progress_ms = $selected.ProgressMs
            duration_ms = $selected.DurationMs
          }
          $json = $payload | ConvertTo-Json -Compress -Depth 3
          [Console]::Out.WriteLine($json)
          [Console]::Out.Flush()
        }
      }
    }
  } catch {
    # Ignore transient WinRT errors and keep polling
  }

  Start-Sleep -Milliseconds 1000
}
