# post_build_installer.ps1
# Ejecutar DESPUÉS de `tauri build`. Parchea el instalador NSIS y el MSI para que
# la carpeta del menú Inicio contenga, además del acceso directo al .exe,
# la guía de usuario en PDF.

$ErrorActionPreference = "Stop"

$root = Resolve-Path "."  # raíz del proyecto MultiPointFull
$pdf = Join-Path $root "docs\Guia-de-Usuario-MultiPoint.pdf"
if (-not (Test-Path $pdf)) {
    Write-Error "No se encontró la guía PDF en $pdf"
}

$nsi = Join-Path "desktop/target/release/nsis/x64" "installer.nsi"
$wxs = Join-Path "desktop/target/release/wix/x64" "main.wxs"

# ---------- NSIS ----------
if (Test-Path $nsi) {
    $content = Get-Content $nsi -Raw

    # 1) Copiar el PDF junto al ejecutable al instalar.
    $exeLine = '  File "${MAINBINARYSRCPATH}"'
    if ($content -match [regex]::Escape($exeLine) -and $content -notlike "*$pdf*") {
        $content = $content -replace [regex]::Escape($exeLine), "$exeLine`n  File `"$pdf`""
    }

    # 2) Acceso directo a la guía en el menú de inicio (tras el acceso directo de la app).
    $startEnd = '  !insertmacro MUI_STARTMENU_WRITE_END'
    $guideShortcut = @"
$startEnd
  ; Acceso directo a la guía de usuario en el menú de inicio
  CreateShortcut "`$SMPROGRAMS\Guía de usuario.lnk" "`$INSTDIR\Guia-de-Usuario-MultiPoint.pdf"
"@
    if ($content -match [regex]::Escape($startEnd) -and $content -notlike "*Guía de usuario.lnk*") {
        $content = $content -replace [regex]::Escape($startEnd), $guideShortcut
    }

    # 3) Desinstalador: eliminar el acceso directo y el archivo PDF.
    $uninstallBlock = '      RMDir "$SMPROGRAMS\$AppStartMenuFolder"`n    ${EndIf}'
    $uninstallReplacement = @"
      ; Eliminar acceso directo y archivo de la guía de usuario
      Delete "`$SMPROGRAMS\Guía de usuario.lnk"
      Delete "`$INSTDIR\Guia-de-Usuario-MultiPoint.pdf"
    ${EndIf}
"@
    if ($content -match [regex]::Escape($uninstallBlock) -and $content -notlike "*Guía de usuario.lnk*") {
        $content = $content -replace [regex]::Escape($uninstallBlock), $uninstallReplacement
    }

    Set-Content $nsi -Value $content -Encoding UTF8

    # Copiar los includes Win\*.nsh de NSIS al directorio del .nsi (makensis los necesita).
    $nsisIncludeWin = "C:\Users\Formacion SENA\AppData\Local\tauri\NSIS-3.13\Include\Win"
    $nsiWinDest = Join-Path (Split-Path $nsi -Parent) "Win"
    if (Test-Path $nsisIncludeWin) {
        Copy-Item -Path $nsisIncludeWin -Destination $nsiWinDest -Recurse -Force -ErrorAction SilentlyContinue
    }

    $makensis = "C:\Users\Formacion SENA\AppData\Local\tauri\NSIS\makensis.exe"
    if (Test-Path $makensis) {
        $nsiDir = Split-Path $nsi -Parent
        & $makensis $nsi
        if ($LASTEXITCODE -eq 0) {
            Write-Host "[build] instalador NSIS recompilado con guía de usuario" -ForegroundColor Green
        } else {
            Write-Warning "makensis terminó con código $LASTEXITCODE"
        }
    } else {
        Write-Warning "makensis no encontrado en $makensis"
    }
}

# ---------- MSI ----------
if (Test-Path $wxs) {
    $content = Get-Content $wxs -Raw

    # 1) Componente con el PDF y su acceso directo en la carpeta de programas del menú Inicio.
    $dirClose = '           </Component>`n        </DirectoryRef>'
    $pdfComponent = @"
$dirClose
            <Component Id="CMP_GuidePDF" Guid="*">
                <File Id="File_GuidePDF" Source="$pdf" Name="Guia-de-Usuario-MultiPoint.pdf" />
                <Shortcut Id="Shortcut_GuidePDF" Name="Guía de usuario" Description="Abre la guía de usuario de MultiPoint" Target="[#File_GuidePDF]" WorkingDirectory="INSTALLDIR" />
                <RegistryValue Root="HKCU" Key="Software\\Jeyson Zuñiga (JZG Apps)\\MultiPoint" Name="Start Menu Guide" Type="integer" Value="1" KeyPath="yes"/>
            </Component>
        </DirectoryRef>
"@
    if ($content -match [regex]::Escape($dirClose) -and $content -notlike "*CMP_GuidePDF*") {
        $content = $content -replace [regex]::Escape($dirClose), $pdfComponent
    }

    # 2) Referenciar el componente en el Feature de shortcuts.
    $featureClose = '                <ComponentRef Id="ApplicationShortcutDesktop" />`n            </Feature>'
    $featureGuide = '                <ComponentRef Id="ApplicationShortcutDesktop" />`n                <ComponentRef Id="CMP_GuidePDF" />`n            </Feature>'
    if ($content -match [regex]::Escape($featureClose) -and $content -notlike "*ComponentRef Id=""CMP_GuidePDF""*") {
        $content = $content -replace [regex]::Escape($featureClose), $featureGuide
    }

    Set-Content $wxs -Value $content -Encoding UTF8

    $candle = "C:\Users\Formacion SENA\AppData\Local\tauri\WixTools314\candle.exe"
    $light = "C:\Users\Formacion SENA\AppData\Local\tauri\WixTools314\light.exe"
    $wxsDir = Split-Path $wxs -Parent
    $wxsobj = Join-Path $wxsDir "main.wxsobj"
    $msiOut = Join-Path $wxsDir "MultiPoint_2.7.0_x64_en-US.msi"

    if ((Test-Path $candle) -and (Test-Path $light)) {
        $wxl = Join-Path $wxsDir "locale.wxl"
        & $candle -arch x64 -ext WixUtilExtension -ext WixUIExtension -o $wxsobj $wxs
        if ($LASTEXITCODE -ne 0) { Write-Warning "candle terminó con código $LASTEXITCODE" }
        else {
            $lightArgs = @("-ext", "WixUtilExtension", "-ext", "WixUIExtension", "-o", $msiOut, $wxsobj)
            if (Test-Path $wxl) { $lightArgs += @("-loc", $wxl) }
            & $light @lightArgs
            if ($LASTEXITCODE -eq 0) {
                Write-Host "[build] instalador MSI recompilado con guía de usuario" -ForegroundColor Green
            } else {
                Write-Warning "light terminó con código $LASTEXITCODE"
            }
        }
    } else {
        Write-Warning "candle/light no encontrados"
    }
}


