# Prueba el análisis de "Registro y restos" SIN borrar nada y guarda un resumen en prueba-registro.txt
# Usa -Explain: además de los hallazgos, lista lo que se omitió y por qué (sección "omitida").
$out = Join-Path $PSScriptRoot 'prueba-registro.txt'
$scan = Join-Path $PSScriptRoot 'src\ps\registry-scan.ps1'
$lines = New-Object System.Collections.Generic.List[string]
$lines.Add("=== Prueba de Registro y restos  $(Get-Date -Format 'dd/MM/yyyy HH:mm:ss') ===")
$lines.Add("(solo lectura: no se borró ni cambió nada)")
try {
  if (-not (Test-Path -LiteralPath $scan)) { throw "Falta $scan (¿lo borró el antivirus?)" }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  $raw = & powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $scan -Explain 2>$null | Out-String
  $sw.Stop()
  $start = $raw.IndexOf('[')
  if ($start -lt 0) { throw "No devolvió una lista: $raw" }
  $parsed = ConvertFrom-Json $raw.Substring($start)
  $items = @(foreach ($x in $parsed) { $x })   # PowerShell 5 devuelve la lista entera como un solo objeto
  $hall = @($items | Where-Object { $_.cat -ne 'omitida' })
  $lines.Add("OK: $($hall.Count) hallazgos y $($items.Count - $hall.Count) omitidas en $([int]$sw.Elapsed.TotalSeconds) s")
  foreach ($g in ($items | Group-Object cat | Sort-Object { $_.Name -eq 'omitida' }, Name)) {
    $lines.Add('')
    $lines.Add("--- $($g.Name): $($g.Count)")
    foreach ($i in $g.Group) { $lines.Add(("  [{0}] {1}  ·  {2}{3}  ·  {4}" -f $i.confidence, $i.title, $i.key, $(if ($i.value) { ' -> ' + $i.value } else { '' }), $i.detail)) }
  }
} catch {
  $lines.Add('ERROR: ' + $_.Exception.Message)
}
[IO.File]::WriteAllLines($out, $lines, (New-Object System.Text.UTF8Encoding($true)))