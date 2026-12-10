# MultiPointFull - crea la BD `multipointfull` y el usuario `multipoint` en MariaDB/MySQL local.
# Uso: powershell -ExecutionPolicy Bypass -File scripts\setup-db.ps1 [-RootPass tu_password]
param(
    [string]$Host_ = "127.0.0.1",
    [int]$Port = 3306,
    [string]$RootPass = "",
    [string]$DbName = "multipointfull",
    [string]$DbUser = "multipoint",
    # Carpeta donde dejar multipoint.conf (req-check.ps1 pasa la del .exe).
    [string]$ConfDir = ""
)

$ErrorActionPreference = "Stop"
$password = -join ((48..57) + (97..122) | Get-Random -Count 24 | ForEach-Object {[char]$_})


function Invoke-Mysql([string]$sql) {
    $exe = $MysqlExe
    $mysqlArgs = @("-h", $Host_, "-P", "$Port", "-u", "root")

    if ($RootPass) {
        $mysqlArgs += @("-p$RootPass")
    }

    $mysqlArgs += @("-e", $sql)

    # Capturar la salida sin convertir advertencias en excepciones
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = "Continue"

    try {
        $output = & $exe @mysqlArgs 2>&1
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousErrorAction
    }

    # Mostrar los mensajes devueltos por MariaDB
    foreach ($line in $output) {
        Write-Host $line
    }

    # Comprobar el resultado real de la ejecución
    if ($exitCode -ne 0) {
        throw "MariaDB fallo ejecutando SQL (codigo $exitCode): $sql"
    }
}


# Preferir el cliente de MariaDB (el cliente de MySQL 8 no soporta auth_gssapi_client de MariaDB)
$MysqlExe = $null
foreach ($c in @("C:\Program Files\MariaDB 13.0\bin\mariadb.exe", "C:\Program Files\MariaDB 12.2\bin\mariadb.exe")) {
    if (Test-Path $c) { $MysqlExe = $c; break }
}
if (-not $MysqlExe) { $MysqlExe = (Get-Command mariadb -ErrorAction SilentlyContinue).Source }
if (-not $MysqlExe) { $MysqlExe = "mysql" }

Write-Host "Creando base de datos $DbName y usuario $DbUser ..."
Invoke-Mysql "CREATE DATABASE IF NOT EXISTS $DbName CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
Invoke-Mysql "CREATE USER IF NOT EXISTS '$DbUser'@'localhost' IDENTIFIED BY '$password';"
Invoke-Mysql "CREATE USER IF NOT EXISTS '$DbUser'@'127.0.0.1' IDENTIFIED BY '$password';"
# asegura la contraseÃ±a aunque el usuario ya existiera de una ejecucion anterior
Invoke-Mysql "ALTER USER '$DbUser'@'localhost' IDENTIFIED BY '$password';"
Invoke-Mysql "ALTER USER '$DbUser'@'127.0.0.1' IDENTIFIED BY '$password';"
Invoke-Mysql "GRANT ALL PRIVILEGES ON $DbName.* TO '$DbUser'@'localhost';"
Invoke-Mysql "GRANT ALL PRIVILEGES ON $DbName.* TO '$DbUser'@'127.0.0.1';"
Invoke-Mysql "FLUSH PRIVILEGES;"

$url = "mysql://${DbUser}:${password}@127.0.0.1:${Port}/${DbName}"

# multipoint.conf junto al .exe (o en server/ durante desarrollo)
$confTargets = @()
if ($ConfDir) { $confTargets += (Join-Path $ConfDir "multipoint.conf") }
if (Test-Path ".\multipoint-server.exe") { $confTargets += (Join-Path (Get-Location) "multipoint.conf") }
$confTargets += (Join-Path $PSScriptRoot "..\server\multipoint.conf")
foreach ($t in $confTargets) {
    $dir = Split-Path $t -Parent
    if (Test-Path $dir) {
        @"
# MultiPointFull - configuracion del servidor (generado por setup-db.ps1)
MP_DB=$url
MP_PORT=8080
"@ | Set-Content -Path $t -Encoding UTF8
        Write-Host "Config escrito: $t"
    }
}

Write-Host ""
Write-Host "Listo. Cadena de conexion:" -ForegroundColor Green
Write-Host "  $url"
Write-Host "El servidor crea las tablas y el usuario admin/admin al arrancar."
