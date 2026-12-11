# MultiPointFull - crea la BD multipointfull y el usuario multipoint en MariaDB/MySQL local.
# Uso: powershell -ExecutionPolicy Bypass -File scripts\setup-db.ps1 [-RootPass tu_password]
param(
    [string]$Host_ = "127.0.0.1",
    [int]$Port = 3306,
    [string]$RootPass = "",
    [string]$DbName = "multipointfull",
    [string]$DbUser = "multipoint",
    [string]$ConfDir = ""
)

$ErrorActionPreference = "Stop"

# Validaciones para evitar identificadores SQL no seguros.
if ($DbName -notmatch '^[A-Za-z0-9_]+$') {
    throw "DbName contiene caracteres no permitidos: $DbName"
}
if ($DbUser -notmatch '^[A-Za-z0-9_]+$') {
    throw "DbUser contiene caracteres no permitidos: $DbUser"
}
if ($Port -lt 1 -or $Port -gt 65535) {
    throw "El puerto debe estar entre 1 y 65535."
}

# Generar contraseña para el usuario de la aplicación.
$password = -join ((48..57) + (97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })

# Buscar el cliente SQL sin depender del PATH.
$MysqlExe = $null
$searchRoots = @(
    [Environment]::GetFolderPath("ProgramFiles"),
    [Environment]::GetFolderPath("ProgramFilesX86"),
    "C:\mariadb",
    "C:\MariaDB"
) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) } | Select-Object -Unique

foreach ($root in $searchRoots) {
    $candidates = @()
    $rootLeaf = Split-Path -Path $root -Leaf

    if ($rootLeaf -like "Program Files*") {
        $installations = Get-ChildItem -LiteralPath $root -Directory -Filter "MariaDB*" -ErrorAction SilentlyContinue
        foreach ($installation in $installations) {
            $candidates += Join-Path $installation.FullName "bin\mariadb.exe"
            $candidates += Join-Path $installation.FullName "bin\mysql.exe"
        }
    }
    else {
        $candidates += Join-Path $root "bin\mariadb.exe"
        $candidates += Join-Path $root "bin\mysql.exe"
    }

    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            $MysqlExe = $candidate
            break
        }
    }

    if ($MysqlExe) {
        break
    }
}

# Como alternativa, buscar ejecutables registrados en PATH.
if (-not $MysqlExe) {
    foreach ($commandName in @("mariadb.exe", "mariadb", "mysql.exe", "mysql")) {
        $command = Get-Command $commandName -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandType -eq "Application" } |
            Select-Object -First 1
        if ($command) {
            $MysqlExe = $command.Source
            if (-not $MysqlExe) {
                $MysqlExe = $command.Definition
            }
            break
        }
    }
}

if (-not $MysqlExe -or -not (Test-Path -LiteralPath $MysqlExe -PathType Leaf)) {
    throw "No se encontro mariadb.exe ni mysql.exe. Verifica la instalacion de MariaDB y la carpeta bin. Rutas revisadas: C:\Program Files\MariaDB*\bin, C:\Program Files (x86)\MariaDB*\bin, C:\mariadb\bin y PATH."
}

Write-Host "Cliente SQL: $MysqlExe" -ForegroundColor DarkGray

function Invoke-Mysql([string]$sql) {
    if (-not $MysqlExe -or -not (Test-Path -LiteralPath $MysqlExe -PathType Leaf)) {
        throw "No se encontro un ejecutable valido de MariaDB/MySQL."
    }

    $mysqlArgs = @("-h", $Host_, "-P", "$Port", "-u", "root")
    if ($RootPass) {
        $mysqlArgs += "-p$RootPass"
    }
    $mysqlArgs += @("-e", $sql)

    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $output = @()
    $exitCode = -1

    try {
        $output = & $MysqlExe @mysqlArgs 2>&1
        $exitCode = $LASTEXITCODE
    }
    catch {
        throw "No fue posible iniciar el cliente SQL '$MysqlExe'. Detalle: $($_.Exception.Message)"
    }
    finally {
        $ErrorActionPreference = $previousErrorAction
    }

    foreach ($line in $output) {
        Write-Host $line
    }

    if ($exitCode -ne 0) {
        throw "MariaDB fallo ejecutando SQL (codigo $exitCode): $sql"
    }
}

Write-Host "Creando base de datos $DbName y usuario $DbUser ..."
Invoke-Mysql "CREATE DATABASE IF NOT EXISTS $DbName CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
Invoke-Mysql "CREATE USER IF NOT EXISTS '$DbUser'@'localhost' IDENTIFIED BY '$password';"
Invoke-Mysql "CREATE USER IF NOT EXISTS '$DbUser'@'127.0.0.1' IDENTIFIED BY '$password';"
Invoke-Mysql "ALTER USER '$DbUser'@'localhost' IDENTIFIED BY '$password';"
Invoke-Mysql "ALTER USER '$DbUser'@'127.0.0.1' IDENTIFIED BY '$password';"
Invoke-Mysql "GRANT ALL PRIVILEGES ON $DbName.* TO '$DbUser'@'localhost';"
Invoke-Mysql "GRANT ALL PRIVILEGES ON $DbName.* TO '$DbUser'@'127.0.0.1';"
Invoke-Mysql "FLUSH PRIVILEGES;"

$url = "mysql://${DbUser}:${password}@127.0.0.1:${Port}/${DbName}"

# Escribir multipoint.conf junto al ejecutable o en server/ durante desarrollo.
$confTargets = @()
if ($ConfDir) {
    $confTargets += Join-Path $ConfDir "multipoint.conf"
}
if (Test-Path ".\multipoint-server.exe") {
    $confTargets += Join-Path (Get-Location) "multipoint.conf"
}
$confTargets += Join-Path $PSScriptRoot "..\server\multipoint.conf"

foreach ($target in ($confTargets | Select-Object -Unique)) {
    $directory = Split-Path -Path $target -Parent
    if (Test-Path -LiteralPath $directory -PathType Container) {
        $configContent = @(
            "# MultiPointFull - configuracion del servidor (generado por setup-db.ps1)",
            "MP_DB=$url",
            "MP_PORT=8080"
        )
        $configContent | Set-Content -LiteralPath $target -Encoding UTF8
        Write-Host "Config escrito: $target"
    }
}

Write-Host ""
Write-Host "Listo. Cadena de conexion:" -ForegroundColor Green
Write-Host "  $url"
Write-Host "El servidor crea las tablas y el usuario admin/admin al arrancar."
