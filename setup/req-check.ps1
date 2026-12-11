# req-check.ps1
# Verificacion de requisitos de MultiPoint (servidor y escritorio).
# -Check: modo silencioso (exit 0 = OK, exit 1 = faltan requisitos).
# Sin argumentos: menu interactivo para revisar e instalar dependencias.
# Requisitos: MariaDB Server (root/multipoint, puerto 3306), base de datos
# multipointfull creada con setup-db.ps1, Microsoft Edge WebView2 Runtime y
# Visual C++ 2015-2022 x64 y variable WebView2 Machine obligatoria.

[CmdletBinding()]
param(
    [switch]$Check,
    [switch]$NoWebView2, # Compatibilidad heredada; ya no omite requisitos WebView2 obligatorios.
    [string]$AppDir = ""
)

$ErrorActionPreference = "Continue"

$WebView2Id = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
$DbName = "multipointfull"
$DbUser = "multipoint"
$RootPass = "multipoint"
$DbPort = 3306
$SetupDbScript = Join-Path $PSScriptRoot "setup-db.ps1"

# ---------------------------------------------------------------------------
# Utilidades
# ---------------------------------------------------------------------------

function Refresh-Path {
    $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $parts = @($machinePath, $userPath) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
    $env:Path = $parts -join ";"
}

function Test-Admin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-Winget {
    Refresh-Path
    return [bool](Get-Command "winget.exe" -CommandType Application -ErrorAction SilentlyContinue)
}

# ---------------------------------------------------------------------------
# MariaDB Server
# ---------------------------------------------------------------------------

function Get-MariaDbExe {
    Refresh-Path

    $roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }
    foreach ($root in $roots) {
        if (-not (Test-Path -LiteralPath $root)) { continue }
        $dirs = Get-ChildItem -LiteralPath $root -Directory -Filter "MariaDB *" -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending
        foreach ($dir in $dirs) {
            $exe = Join-Path $dir.FullName "bin\mariadb.exe"
            if (Test-Path -LiteralPath $exe -PathType Leaf) {
                return $exe
            }
        }
    }

    $command = Get-Command "mariadb" -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($command) { return $command.Source }

    return $null
}

function Get-MariaDbBinDirectory {
    $roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ } | Select-Object -Unique
    foreach ($root in $roots) {
        if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
        $dirs = Get-ChildItem -LiteralPath $root -Directory -Filter "MariaDB*" -ErrorAction SilentlyContinue |
            Sort-Object Name -Descending
        foreach ($dir in $dirs) {
            $bin = Join-Path $dir.FullName "bin"
            if (Test-Path -LiteralPath (Join-Path $bin "mariadb-install-db.exe") -PathType Leaf) {
                return $bin
            }
        }
    }

    $command = Get-Command "mariadb-install-db.exe" -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($command) { return (Split-Path -Path $command.Source -Parent) }
    return $null
}

function Initialize-MariaDbService {
    Write-Host "" 
    Write-Host "Inicializando el servicio MariaDB..." -ForegroundColor Cyan

    if (-not (Test-Admin)) {
        Write-Host "Se requieren permisos de administrador para inicializar e iniciar MariaDB." -ForegroundColor Red
        return $false
    }

    $existingService = Get-Service -Name "MariaDB" -ErrorAction SilentlyContinue
    if ($existingService) {
        if ($existingService.Status -ne "Running") {
            try {
                Start-Service -Name "MariaDB" -ErrorAction Stop
                $existingService = Get-Service -Name "MariaDB"
            }
            catch {
                Write-Host "No se pudo iniciar el servicio MariaDB: $($_.Exception.Message)" -ForegroundColor Red
                return $false
            }
        }
        if ($existingService.Status -eq "Running") {
            Write-Host "El servicio MariaDB ya existe y esta iniciado." -ForegroundColor Green
            return $true
        }
    }

    $bin = Get-MariaDbBinDirectory
    if (-not $bin) {
        Write-Host "No se encontro mariadb-install-db.exe en la instalacion de MariaDB." -ForegroundColor Red
        return $false
    }

    $installDb = Join-Path $bin "mariadb-install-db.exe"
    $dataDir = "C:\mariadb-data"
    try {
        & $installDb "--datadir=$dataDir" "--service=MariaDB" "--password=$RootPass" "--port=$DbPort"
        $installExitCode = $LASTEXITCODE
        if ($installExitCode -ne 0) {
            Write-Host "mariadb-install-db.exe termino con el codigo $installExitCode." -ForegroundColor Red
            return $false
        }

        Start-Service -Name "MariaDB" -ErrorAction Stop
        $service = Get-Service -Name "MariaDB" -ErrorAction Stop
        if ($service.Status -ne "Running") {
            Write-Host "El servicio MariaDB se creo, pero no quedo iniciado." -ForegroundColor Red
            return $false
        }

        Write-Host "MariaDB inicializado e iniciado correctamente en el puerto $DbPort." -ForegroundColor Green
        return $true
    }
    catch {
        Write-Host "Error al inicializar o iniciar MariaDB: $($_.Exception.Message)" -ForegroundColor Red
        return $false
    }
}

function Test-MariaDbInstalled {
    return [bool](Get-MariaDbExe)
}

function Test-MariaDbService {
    $service = Get-Service -Name "MariaDB*" -ErrorAction SilentlyContinue | Select-Object -First 1
    return [bool]$service
}

function Test-Port3306 {
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $connect = $client.BeginConnect("127.0.0.1", $DbPort, $null, $null)
        $ok = $connect.AsyncWaitHandle.WaitOne(1500, $false)
        if ($ok) {
            $client.EndConnect($connect)
            $client.Close()
            return $true
        }
        $client.Close()
        return $false
    }
    catch {
        return $false
    }
}

function Invoke-MariaDb {
    param(
        [string]$User = "root",
        [string]$Password = "",
        [string]$Sql,
        [switch]$OutputOnly
    )

    $exe = Get-MariaDbExe
    if (-not $exe) {
        if ($OutputOnly) { return $null }
        return 1
    }

    $cliArgs = @("-h", "127.0.0.1", "-P", "$DbPort", "-u", $User, "--connect-timeout=5", "-N", "-B", "-e", $Sql)
    if ($Password) { $cliArgs = @("-p$Password") + $cliArgs }

    $output = & $exe @cliArgs 2>&1
    $exitCode = $LASTEXITCODE

    if ($OutputOnly) {
        if ($exitCode -ne 0) { return $null }
        return (($output | ForEach-Object { "$_" }) -join [Environment]::NewLine).Trim()
    }

    return $exitCode
}

function Test-MariaDbConfigured {
    if (-not (Test-MariaDbInstalled)) { return $false }
    if (-not (Test-Port3306)) { return $false }
    return ((Invoke-MariaDb -User "root" -Password $RootPass -Sql "SELECT 1") -eq 0)
}

function Test-DatabaseReady {
    if (-not (Test-MariaDbConfigured)) { return $false }

    $sql = "SELECT COUNT(*) FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME='$DbName'"
    $result = Invoke-MariaDb -User "root" -Password $RootPass -Sql $sql -OutputOnly
    if ($null -eq $result) { return $false }

    [long]$databaseCount = 0
    if (-not [long]::TryParse($result.Trim(), [ref]$databaseCount)) { return $false }
    if ($databaseCount -lt 1) { return $false }

    if ($AppDir) {
        $conf = Join-Path $AppDir "multipoint.conf"
        if (-not (Test-Path -LiteralPath $conf -PathType Leaf)) { return $false }
    }

    return $true
}

function Install-MariaDbServer {
    if (-not (Test-Winget)) {
        Write-Host "WinGet no esta disponible. Usa la opcion 8 para intentar repararlo." -ForegroundColor Red
        Read-Host "Pulsa Enter para continuar" | Out-Null
        return
    }

    Write-Host ""
    Write-Host "Instalando MariaDB Server (ultima version) con WinGet..." -ForegroundColor Cyan
    Write-Host "Si Windows solicita permisos de administrador, acepta la elevacion." -ForegroundColor Yellow

    try {
        & winget.exe install --id "MariaDB.Server" --source winget --exact --silent `
            --accept-package-agreements --accept-source-agreements
        $exitCode = $LASTEXITCODE
        if ($exitCode -eq 0) {
            Write-Host "MariaDB Server se instalo correctamente." -ForegroundColor Green
        }
        elseif ($exitCode -eq -1978335189) {
            Write-Host "MariaDB Server ya estaba instalado." -ForegroundColor Yellow
        }
        else {
            Write-Host "WinGet termino con el codigo $exitCode." -ForegroundColor Red
        }
    }
    catch {
        Write-Host "No se pudo ejecutar WinGet: $($_.Exception.Message)" -ForegroundColor Red
    }

    Refresh-Path

    if (Test-MariaDbInstalled) {
        [void](Initialize-MariaDbService)
    }
    else {
        Write-Host "No se pudo localizar la instalacion de MariaDB despues de WinGet." -ForegroundColor Red
    }

    Read-Host "Pulsa Enter para continuar" | Out-Null
}

function Set-MariaDbConfiguration {
    if (-not (Test-MariaDbInstalled)) {
        Write-Host "MariaDB Server no esta instalado. Usa la opcion 1 primero." -ForegroundColor Red
        Read-Host "Pulsa Enter para continuar" | Out-Null
        return
    }

    Write-Host ""
    Write-Host "Configurando MariaDB Server (root/$RootPass, puerto $DbPort)..." -ForegroundColor Cyan

    $service = Get-Service -Name "MariaDB*" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($service -and $service.Status -ne "Running") {
        Write-Host "Iniciando el servicio $($service.Name)..." -ForegroundColor Cyan
        try { Start-Service -Name $service.Name -ErrorAction Stop }
        catch { Write-Host "No se pudo iniciar el servicio (se requieren permisos de administrador)." -ForegroundColor Yellow }
    }

    if (-not (Test-Port3306)) {
        Write-Host ""
        Write-Host "MariaDB no responde en el puerto $DbPort." -ForegroundColor Red
        Write-Host "Revisa que el servicio MariaDB este iniciado y que my.ini tenga port=$DbPort." -ForegroundColor Yellow
        Write-Host "Despues ejecuta de nuevo esta opcion." -ForegroundColor Yellow
        Read-Host "Pulsa Enter para continuar" | Out-Null
        return
    }

    $current = $null
    foreach ($candidate in @($RootPass, "")) {
        if ((Invoke-MariaDb -User "root" -Password $candidate -Sql "SELECT 1") -eq 0) {
            $current = $candidate
            break
        }
    }

    if ($null -eq $current) {
        Write-Host "No se pudo entrar como root con la contrasena esperada." -ForegroundColor Yellow
        $entered = Read-Host "Escribe la contrasena actual de root (Enter si esta vacia)"
        if ((Invoke-MariaDb -User "root" -Password $entered -Sql "SELECT 1") -eq 0) {
            $current = $entered
        }
    }

    if ($null -eq $current) {
        Write-Host "No se pudo autenticar como root. Verifica la contrasena o reinstala MariaDB." -ForegroundColor Red
        Read-Host "Pulsa Enter para continuar" | Out-Null
        return
    }

    if ($current -ne $RootPass) {
        $sql = @(
            "ALTER USER 'root'@'localhost' IDENTIFIED BY '$RootPass';",
            "CREATE USER IF NOT EXISTS 'root'@'127.0.0.1' IDENTIFIED BY '$RootPass';",
            "ALTER USER 'root'@'127.0.0.1' IDENTIFIED BY '$RootPass';",
            "GRANT ALL PRIVILEGES ON *.* TO 'root'@'127.0.0.1' WITH GRANT OPTION;",
            "FLUSH PRIVILEGES;"
        ) -join " "
        if ((Invoke-MariaDb -User "root" -Password $current -Sql $sql) -ne 0) {
            Write-Host "No se pudo cambiar la contrasena de root (se requieren permisos de administrador)." -ForegroundColor Red
            Read-Host "Pulsa Enter para continuar" | Out-Null
            return
        }
    }

    if (Test-MariaDbConfigured) {
        Write-Host "MariaDB configurado: root / $RootPass en 127.0.0.1:$DbPort" -ForegroundColor Green
    }
    else {
        Write-Host "La configuracion no quedo operativa. Revisa el servicio y el puerto $DbPort." -ForegroundColor Red
    }

    Read-Host "Pulsa Enter para continuar" | Out-Null
}

function Install-Database {
    if (-not (Test-MariaDbConfigured)) {
        Write-Host "Primero configura MariaDB (opcion 2). La creacion de la base de datos esta bloqueada." -ForegroundColor Red
        Read-Host "Pulsa Enter para continuar" | Out-Null
        return
    }

    if (-not (Test-Path -LiteralPath $SetupDbScript -PathType Leaf)) {
        Write-Host "No se encontro setup-db.ps1 junto a este script:" -ForegroundColor Red
        Write-Host "  $SetupDbScript" -ForegroundColor Yellow
        Read-Host "Pulsa Enter para continuar" | Out-Null
        return
    }

    $sqlArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $SetupDbScript, "-RootPass", $RootPass)
    if ($AppDir) { $sqlArgs += @("-ConfDir", $AppDir) }

    Write-Host ""
    Write-Host "Creando la base de datos $DbName con setup-db.ps1..." -ForegroundColor Cyan
    & powershell.exe @sqlArgs
    Read-Host "Pulsa Enter para continuar" | Out-Null
}

# ---------------------------------------------------------------------------
# Microsoft Edge WebView2 Runtime
# ---------------------------------------------------------------------------

function Get-WebView2Executable {
    $folders = @()

    if ($env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER) {
        $folders += $env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER
    }

    foreach ($scope in @("User", "Machine")) {
        $value = [Environment]::GetEnvironmentVariable("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", $scope)
        if ($value) { $folders += $value }
    }

    foreach ($folder in ($folders | Select-Object -Unique)) {
        $exe = Join-Path $folder "msedgewebview2.exe"
        if (Test-Path -LiteralPath $exe -PathType Leaf) { return $exe }
    }

    $registryKeys = @(
        "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$WebView2Id",
        "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$WebView2Id",
        "HKCU:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$WebView2Id"
    )

    foreach ($key in $registryKeys) {
        $properties = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
        if ($properties -and $properties.pv -and $properties.pv -ne "0.0.0.0") {
            $installLocation = $properties.installLocation
            if ($installLocation) {
                $candidate = Join-Path $installLocation "msedgewebview2.exe"
                if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
            }
        }
    }

    $programRoots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ } | Select-Object -Unique
    foreach ($root in $programRoots) {
        $runtimeRoot = Join-Path $root "Microsoft\EdgeWebView\Application"
        if (Test-Path -LiteralPath $runtimeRoot -PathType Container) {
            $runtimeExe = Get-ChildItem -LiteralPath $runtimeRoot -Filter "msedgewebview2.exe" -File -Recurse -ErrorAction SilentlyContinue |
                Select-Object -First 1
            if ($runtimeExe) { return $runtimeExe.FullName }
        }
    }

    return $null
}

function Test-WebView2 {
    return [bool](Get-WebView2Executable)
}

function Get-WebView2MachineFolder {
    return [Environment]::GetEnvironmentVariable("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", "Machine")
}

function Test-WebView2MachineFolder {
    $machineFolder = Get-WebView2MachineFolder
    if (-not $machineFolder) { return $false }
    $machineExe = Join-Path $machineFolder "msedgewebview2.exe"
    return (Test-Path -LiteralPath $machineExe -PathType Leaf)
}

function Set-WebView2MachineFolder {
    Write-Host ""
    Write-Host "Configuracion de WEBVIEW2_BROWSER_EXECUTABLE_FOLDER (Machine)" -ForegroundColor Cyan

    $exePath = Get-WebView2Executable
    if (-not $exePath) {
        Write-Host "No se encontro msedgewebview2.exe en las rutas detectadas." -ForegroundColor Red
        Read-Host "Pulsa Enter para continuar" | Out-Null
        return
    }

    $folder = Split-Path -Path $exePath -Parent
    if (-not (Test-Admin)) {
        Write-Host "Se requieren permisos de administrador para crear una variable de equipo." -ForegroundColor Yellow
        Write-Host "Ruta detectada: $folder" -ForegroundColor Cyan
        Read-Host "Pulsa Enter para continuar" | Out-Null
        return
    }

    try {
        [Environment]::SetEnvironmentVariable("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", $folder, "Machine")
        $env:WEBVIEW2_BROWSER_EXECUTABLE_FOLDER = $folder
        Write-Host "Variable de equipo configurada: $folder" -ForegroundColor Green
    }
    catch {
        Write-Host "No se pudo configurar la variable: $($_.Exception.Message)" -ForegroundColor Red
    }

    Read-Host "Pulsa Enter para continuar" | Out-Null
}

function Install-WebView2 {
    if (-not (Test-Winget)) {
        Write-Host "WinGet no esta disponible. Usa la opcion 8 para intentar repararlo." -ForegroundColor Red
        Read-Host "Pulsa Enter para continuar" | Out-Null
        return
    }

    Write-Host ""
    Write-Host "Instalando Microsoft Edge WebView2 Runtime..." -ForegroundColor Cyan
    try {
        & winget.exe install --id "Microsoft.EdgeWebView2Runtime" --source winget --exact --silent `
            --accept-package-agreements --accept-source-agreements
        $exitCode = $LASTEXITCODE
        if ($exitCode -eq 0) {
            Write-Host "WebView2 Runtime se instalo correctamente." -ForegroundColor Green
        }
        elseif ($exitCode -eq -1978335189) {
            Write-Host "WebView2 Runtime ya estaba instalado." -ForegroundColor Yellow
        }
        else {
            Write-Host "WinGet termino con el codigo $exitCode." -ForegroundColor Red
        }
    }
    catch {
        Write-Host "No se pudo ejecutar WinGet: $($_.Exception.Message)" -ForegroundColor Red
    }

    Read-Host "Pulsa Enter para continuar" | Out-Null
}

# ---------------------------------------------------------------------------
# Visual C++ 2015-2022 x64
# ---------------------------------------------------------------------------

function Test-VCRedist {
    $keys = @(
        "HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64",
        "HKLM:\SOFTWARE\WOW6432Node\Microsoft\VisualStudio\14.0\VC\Runtimes\x64"
    )

    foreach ($key in $keys) {
        $properties = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
        if ($properties -and $properties.Installed -eq 1) { return $true }
    }

    return $false
}

function Install-VCRedist {
    if (-not (Test-Winget)) {
        Write-Host "WinGet no esta disponible. Usa la opcion 8 para intentar repararlo." -ForegroundColor Red
        Read-Host "Pulsa Enter para continuar" | Out-Null
        return
    }

    Write-Host ""
    Write-Host "Instalando Visual C++ 2015-2022 x64..." -ForegroundColor Cyan
    try {
        & winget.exe install --id "Microsoft.VCRedist.2015+.x64" --source winget --exact --silent `
            --accept-package-agreements --accept-source-agreements
        $exitCode = $LASTEXITCODE
        if ($exitCode -eq 0) {
            Write-Host "Visual C++ 2015-2022 x64 se instalo correctamente." -ForegroundColor Green
        }
        elseif ($exitCode -eq -1978335189) {
            Write-Host "Visual C++ 2015-2022 x64 ya estaba instalado." -ForegroundColor Yellow
        }
        else {
            Write-Host "WinGet termino con el codigo $exitCode." -ForegroundColor Red
        }
    }
    catch {
        Write-Host "No se pudo ejecutar WinGet: $($_.Exception.Message)" -ForegroundColor Red
    }

    Read-Host "Pulsa Enter para continuar" | Out-Null
}

# ---------------------------------------------------------------------------
# WinGet (reparacion)
# ---------------------------------------------------------------------------

function Install-WingetModule {
    Write-Host ""

    if (-not (Test-Admin)) {
        Write-Host "Esta operacion requiere PowerShell como Administrador." -ForegroundColor Red
        Write-Host "Abre PowerShell como administrador y ejecuta:" -ForegroundColor Yellow
        Write-Host "  Install-PackageProvider -Name NuGet -Force" -ForegroundColor White
        Write-Host "  Install-Module Microsoft.WinGet.Client -Force -Repository PSGallery" -ForegroundColor White
        Write-Host "  Repair-WinGetPackageManager -AllUsers" -ForegroundColor White
        Read-Host "Pulsa Enter para continuar" | Out-Null
        return
    }

    try {
        Write-Host "Instalando o reparando WinGet..." -ForegroundColor Cyan
        Install-PackageProvider -Name NuGet -Force -ErrorAction Stop | Out-Null
        Install-Module -Name Microsoft.WinGet.Client -Force -Repository PSGallery -ErrorAction Stop
        Import-Module Microsoft.WinGet.Client -ErrorAction Stop

        if (Get-Command Repair-WinGetPackageManager -ErrorAction SilentlyContinue) {
            Repair-WinGetPackageManager -AllUsers -ErrorAction Stop
            Write-Host "Proceso de reparacion completado." -ForegroundColor Green
        }
        else {
            Write-Host "El modulo no proporciono Repair-WinGetPackageManager." -ForegroundColor Yellow
        }
    }
    catch {
        Write-Host "No se pudo reparar WinGet: $($_.Exception.Message)" -ForegroundColor Red
    }

    Refresh-Path
    Read-Host "Pulsa Enter para continuar" | Out-Null
}

# ---------------------------------------------------------------------------
# Estado
# ---------------------------------------------------------------------------

function Get-Status {
    return @{
        WebView2          = Test-WebView2
        WebView2Machine   = Test-WebView2MachineFolder
        VCRedist          = Test-VCRedist
        MariaDbInstalled  = Test-MariaDbInstalled
        MariaDbConfigured = Test-MariaDbConfigured
        DatabaseReady     = Test-DatabaseReady
        Port3306          = Test-Port3306
        Winget            = Test-Winget
    }
}

function Show-Status {
    $status = Get-Status
    Clear-Host

    # Encabezado MULTIPOINT: tipografia ASCII 5x7, limpia y legible.
    $bannerWidth = 67
    $innerWidth = $bannerWidth - 4
    $bannerBorder = "+" + ("-" * ($bannerWidth - 2)) + "+"
    $logo = @(
        "#...# #...# #.... ##### ##### ####. .###. ##### #...# #####",
        "##.## #...# #.... ..#.. ..#.. #...# #...# ..#.. ##..# ..#..",
        "#.#.# #...# #.... ..#.. ..#.. #...# #...# ..#.. ##..# ..#..",
        "#...# #...# #.... ..#.. ..#.. ####. #...# ..#.. #.#.# ..#..",
        "#...# #...# #.... ..#.. ..#.. #.... #...# ..#.. #..## ..#..",
        "#...# #...# #.... ..#.. ..#.. #.... #...# ..#.. #..## ..#..",
        "#...# .###. ##### ..#.. ##### #.... .###. ##### #...# ..#.."
    )

    Write-Host $bannerBorder -ForegroundColor DarkCyan
    foreach ($line in $logo) {
        $padding = [Math]::Max(0, [int](($innerWidth - $line.Length) / 2))
        $content = (" " * $padding) + $line
        Write-Host ("| " + $content.PadRight($innerWidth) + " |") -ForegroundColor Cyan
    }
    Write-Host ("| " + "ADMINISTRADOR DE REQUISITOS".PadLeft([int](($innerWidth + 27) / 2)).PadRight($innerWidth) + " |") -ForegroundColor White
    Write-Host ("| " + "Version 2.0.2  -  Verificacion del entorno".PadLeft([int](($innerWidth + 43) / 2)).PadRight($innerWidth) + " |") -ForegroundColor DarkGray
    Write-Host $bannerBorder -ForegroundColor DarkCyan
    Write-Host ""

    function Write-StatusRow {
        param(
            [bool]$Ok,
            [string]$Label,
            [string]$Extra = ""
        )

        if ($Ok) {
            Write-Host " [ OK ] " -ForegroundColor Green -NoNewline
        }
        else {
            Write-Host " [FALTA] " -ForegroundColor Red -NoNewline
        }

        Write-Host $Label -NoNewline
        if ($Extra) { Write-Host " ($Extra)" -ForegroundColor DarkGray -NoNewline }
        Write-Host ""
    }

    $webViewExtra = Get-WebView2Executable
    if (-not $webViewExtra -and $status.WebView2) { $webViewExtra = "Detectado" }

    $mariadbExtra = Get-MariaDbExe
    if (-not $mariadbExtra) { $mariadbExtra = "no instalado" }

    Write-StatusRow -Ok $status.MariaDbInstalled -Label "MariaDB Server" -Extra "$mariadbExtra"
    Write-StatusRow -Ok $status.MariaDbConfigured -Label "MariaDB root/$RootPass en 127.0.0.1:$DbPort"
    Write-StatusRow -Ok $status.DatabaseReady -Label "Base de datos $DbName y multipoint.conf"
    # WebView2 solo se marca como OK cuando el Runtime esta instalado
    # y la variable de entorno Machine apunta a una carpeta valida.
    $webView2Ready = ($status.WebView2 -and $status.WebView2Machine)
    $webView2MachineFolder = Get-WebView2MachineFolder
    $webView2Detail = if ($webViewExtra) { $webViewExtra } else { "Runtime no detectado" }

    if ($webView2MachineFolder) {
        $webView2Detail += " | Machine: $webView2MachineFolder"
    }
    else {
        $webView2Detail += " | Variable Machine no configurada"
    }

    Write-StatusRow -Ok $webView2Ready -Label "Microsoft Edge WebView2 Runtime + variable Machine" -Extra $webView2Detail
    Write-StatusRow -Ok $status.VCRedist -Label "Visual C++ 2015-2022 x64"

    if ($status.Winget) {
        Write-Host " [ OK ] winget disponible" -ForegroundColor Green
    }
    else {
        Write-Host " [ -- ] winget no disponible (opcion 8 para repararlo)" -ForegroundColor DarkYellow
    }

    if (-not (Test-Admin)) {
        Write-Host " [ -- ] Ejecuta como Administrador para instalar servicios y cambiar root." -ForegroundColor DarkYellow
    }

    Write-Host ""
    return $status
}

function Test-AllRequired {
    param($Status)

    if (-not $Status.MariaDbConfigured) { return $false }
    if (-not $Status.DatabaseReady) { return $false }
    if (-not $Status.VCRedist) { return $false }
    if (-not $Status.WebView2) { return $false }
    if (-not $Status.WebView2Machine) { return $false }
    return $true
}

# ---------------------------------------------------------------------------
# Modo silencioso
# ---------------------------------------------------------------------------

if ($Check) {
    $status = Get-Status
    if (Test-AllRequired -Status $status) { exit 0 }
    exit 1
}

# ---------------------------------------------------------------------------
# Menu interactivo
# ---------------------------------------------------------------------------

while ($true) {
    $status = Show-Status

    if (Test-AllRequired -Status $status) {
        Write-Host "Todos los requisitos obligatorios estan listos." -ForegroundColor Green
        Write-Host ""
        Read-Host "Pulsa Enter para salir" | Out-Null
        exit 0
    }

    Write-Host "REQUISITOS PENDIENTES" -ForegroundColor Red
    Write-Host "Menu:" -ForegroundColor Yellow
    Write-Host "  1) Instalar MariaDB Server (ultima version, winget)"
    Write-Host "  2) Configurar MariaDB: root/$RootPass, puerto $DbPort"
    if ($status.MariaDbConfigured) {
        Write-Host "  3) Crear base de datos $DbName (setup-db.ps1)"
    }
    else {
        Write-Host "  3) Crear base de datos (bloqueado: configura MariaDB primero)" -ForegroundColor DarkGray
    }
    Write-Host "  4) Instalar Microsoft Edge WebView2 Runtime"
    Write-Host "  5) Configurar WEBVIEW2_BROWSER_EXECUTABLE_FOLDER (Machine, obligatorio)"
    Write-Host "  6) Instalar Visual C++ 2015-2022 x64"
    Write-Host "  7) Volver a verificar"
    Write-Host "  8) Instalar o reparar WinGet"
    Write-Host "  0) Salir"
    Write-Host ""

    $option = Read-Host "Opcion"

    switch ($option) {
        "1" { Install-MariaDbServer }
        "2" { Set-MariaDbConfiguration }
        "3" {
            if ($status.MariaDbConfigured) {
                Install-Database
            }
            else {
                Write-Host "Opcion bloqueada: debes configurar MariaDB (opcion 2) antes de crear la base de datos." -ForegroundColor Red
                Start-Sleep -Seconds 2
            }
        }
        "4" { Install-WebView2 }
        "5" { Set-WebView2MachineFolder }
        "6" { Install-VCRedist }
        "7" { }
        "8" { Install-WingetModule }
        "0" {
            Write-Host "Faltan requisitos. MultiPoint no puede iniciar correctamente." -ForegroundColor Red
            Read-Host "Pulsa Enter para salir" | Out-Null
            exit 1
        }
        default {
            Write-Host "Opcion no valida." -ForegroundColor Yellow
            Start-Sleep -Seconds 1
        }
    }
}
