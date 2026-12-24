<?php
/**
 * Export (SOLO LECTURA) del kanban y la base de conocimiento del backoffice de Underc0de Day
 * (underc0deday.com/backoffice, MySQL) para scripts/ucday-importar-e2.mjs.
 *
 * Se corre en el servidor viejo leyendo el script por stdin (no se copia nada allá):
 *   ssh underc0de-vps '/opt/php8-3/bin/php -q' < scripts/ucday-exportar-e2.php > ucday-e2.json
 *
 * Solo hace SELECT dentro de una transacción READ ONLY. Lee las credenciales de config.php y NO
 * las imprime; de config.php solo se exporta CLAUDE_MODEL (nombre del modelo, no es secreto), nunca
 * CLAUDE_API_KEY. La salida tiene datos internos: no se versiona; se copia con permisos 600 y se
 * borra al terminar. Las imágenes de tareas se copian aparte (uploads/tareas).
 */
require '/home/ucday/public_html/backoffice/config.php';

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
    'tareas_columnas'   => 'SELECT * FROM tareas_columnas ORDER BY id',
    'tareas'            => 'SELECT * FROM tareas ORDER BY id',
    'tarea_comentarios' => 'SELECT * FROM tarea_comentarios ORDER BY id',
    'tarea_imagenes'    => 'SELECT * FROM tarea_imagenes ORDER BY id',
    'kb_archivos'       => 'SELECT * FROM kb_archivos ORDER BY id',
    'configuracion'     => "SELECT clave, valor FROM configuracion WHERE clave = 'kb_texto'",
] as $k => $sql) {
    $out[$k] = $pdo->query($sql)->fetchAll();
}
$pdo->rollBack();
$out['claude_model'] = defined('CLAUDE_MODEL') ? (string) CLAUDE_MODEL : null;

echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR), "\n";
