<?php
/**
 * Export (SOLO LECTURA) del backoffice de Underc0de Day (underc0deday.com/backoffice, MySQL
 * ucday_sistema) para scripts/ucday-importar.mjs. Trae TODAS las tablas (también tareas, columnas,
 * comentarios, imágenes y base de conocimiento, que importa E2).
 *
 * Se corre en el VPS leyendo el script por stdin (no se copia nada a la carpeta del sistema viejo):
 *   umask 077; /opt/php8-3/bin/php-cli < scripts/ucday-exportar.php > /root/ucday-export.json
 *
 * Solo hace SELECT dentro de una transacción de solo lectura. Lee las credenciales de config.php y
 * no las imprime. De configuracion exporta solo claves conocidas (nunca secretos de config.php).
 * La salida tiene datos personales y hashes de contraseñas (para --sync-passwords): no se versiona,
 * queda con permisos 600 y se borra al terminar.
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

$existe = function (string $t) use ($pdo): bool {
    $st = $pdo->prepare('SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?');
    $st->execute([$t]);
    return (int)$st->fetchColumn() > 0;
};

$out = [
    'exportedAt' => date('c'),
    'origen' => 'underc0deday.com/backoffice',
    // Constantes no secretas de config.php (referencia para el import).
    'constantes' => [
        'ROWS_PER_PAGE' => defined('ROWS_PER_PAGE') ? ROWS_PER_PAGE : null,
        'APP_TIMEZONE'  => defined('APP_TIMEZONE') ? APP_TIMEZONE : null,
        'CLAUDE_MODEL'  => defined('CLAUDE_MODEL') ? CLAUDE_MODEL : null,
    ],
];
$tablas = [
    'usuarios'           => 'SELECT id, nombre, email, password_hash, activo, creado_en FROM usuarios ORDER BY id',
    'staff'              => 'SELECT * FROM staff ORDER BY id',
    'niveles_sponsoreo'  => 'SELECT * FROM niveles_sponsoreo ORDER BY id',
    'tipos_stand'        => 'SELECT * FROM tipos_stand ORDER BY id',
    'areas'              => 'SELECT * FROM areas ORDER BY id',
    'area_staff'         => 'SELECT * FROM area_staff ORDER BY area_id, staff_id',
    'empresas'           => 'SELECT * FROM empresas ORDER BY id',
    'ingresos'           => 'SELECT * FROM ingresos ORDER BY id',
    'egresos'            => 'SELECT * FROM egresos ORDER BY id',
    'asistentes'         => 'SELECT * FROM asistentes ORDER BY id',
    'tareas_columnas'    => 'SELECT * FROM tareas_columnas ORDER BY id',
    'tareas'             => 'SELECT * FROM tareas ORDER BY id',
    'tarea_comentarios'  => 'SELECT * FROM tarea_comentarios ORDER BY id',
    'tarea_imagenes'     => 'SELECT * FROM tarea_imagenes ORDER BY id',
    'kb_archivos'        => 'SELECT * FROM kb_archivos ORDER BY id',
];
foreach ($tablas as $k => $sql) {
    $out[$k] = $existe($k) ? $pdo->query($sql)->fetchAll() : [];
}
// configuracion: solo las claves del sistema (evento, dólar, texto de la base de conocimiento).
$claves = ['nombre_evento', 'fecha_evento', 'cotizacion_dolar', 'dolar_modo', 'dolar_tipo', 'dolar_actualizado', 'dolar_ultimo_intento', 'kb_texto'];
$st = $pdo->prepare('SELECT clave, valor FROM configuracion WHERE clave IN (' . implode(',', array_fill(0, count($claves), '?')) . ')');
$st->execute($claves);
$out['configuracion'] = $st->fetchAll();
$pdo->rollBack();

echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE), "\n";
