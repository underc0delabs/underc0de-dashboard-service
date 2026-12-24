<?php
/**
 * Export (SOLO LECTURA) de los eventos del sistema de gestión en PHP (underc0de.com/gestion,
 * MySQL undercom_bd) y sus asignaciones de staff, merchandising y speakers, para
 * scripts/gestion-importar.mjs.
 *
 * Se corre en el servidor de gestión leyendo el script por stdin (no se copia nada allá):
 *   ssh underc0de-gestion '/opt/php8-3/bin/php-cli' < scripts/gestion-exportar-e4.php > gestion-e4.json
 *
 * Solo hace SELECT. Lee las credenciales de config.php (no las imprime). La salida tiene datos
 * internos: no se versiona; se copia con permisos 600 y se borra al terminar.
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
    'eventos'              => 'SELECT * FROM eventos ORDER BY id',
    'evento_staff'         => 'SELECT * FROM evento_staff ORDER BY evento_id, staff_id',
    'evento_merchandising' => 'SELECT * FROM evento_merchandising ORDER BY evento_id, merchandising_id',
    'evento_speakers'      => 'SELECT * FROM evento_speakers ORDER BY evento_id, speaker_id',
] as $k => $sql) {
    $out[$k] = $pdo->query($sql)->fetchAll();
}
$pdo->rollBack();

echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), "\n";
