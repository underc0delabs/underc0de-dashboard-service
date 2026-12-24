<?php
/**
 * Export (SOLO LECTURA) de empresas, pasantes, pasantías y publicaciones del sistema de gestión
 * en PHP (underc0de.com/gestion, MySQL undercom_bd) para scripts/gestion-importar.mjs.
 *
 * Se corre en el servidor de gestión leyendo el script por stdin (no se copia nada allá):
 *   ssh underc0de-gestion '/opt/php8-3/bin/php-cli' < scripts/gestion-exportar-e3.php > gestion-e3.json
 *
 * Solo hace SELECT. Lee las credenciales de config.php (no las imprime). La salida tiene datos
 * personales (teléfonos, emails): no se versiona; se copia con permisos 600 y se borra al terminar.
 */
require '/home/undercom/public_html/gestion/config.php';

$pdo = new PDO(
    'mysql:host=' . DB_HOST . ';dbname=' . DB_NAME . ';charset=utf8mb4',
    DB_USER,
    DB_PASS,
    [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]
);
$pdo->exec('SET SESSION TRANSACTION READ ONLY');
$pdo->beginTransaction();

$out = ['exportedAt' => date('c')];
foreach ([
    'empresas'      => 'SELECT * FROM empresas ORDER BY id',
    'pasantes'      => 'SELECT * FROM pasantes ORDER BY id',
    'pasantias'     => 'SELECT * FROM pasantias ORDER BY id',
    'publicaciones' => 'SELECT * FROM publicaciones ORDER BY id',
] as $k => $sql) {
    $out[$k] = $pdo->query($sql)->fetchAll();
}
$pdo->rollBack();

echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), "\n";
