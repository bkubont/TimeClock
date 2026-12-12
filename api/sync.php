<?php
// Optional cloud copy: merges the phone's records with the server's and returns the result.
header('Content-Type: application/json');
header('Cache-Control: no-store');

function fail(int $code, string $message): void {
    http_response_code($code);
    echo json_encode(['error' => $message]);
    exit;
}

if (!is_file(__DIR__ . '/config.php')) fail(503, 'Sync is not set up.');
$config = require __DIR__ . '/config.php';
$key = (string) ($config['key'] ?? '');
if (strlen($key) < 20) fail(503, 'Sync key is too short.');
if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail(405, 'POST only.');
if (!hash_equals($key, (string) ($_SERVER['HTTP_X_SYNC_KEY'] ?? ''))) fail(401, 'Wrong key.');

$raw = file_get_contents('php://input', false, null, 0, 8_000_001);
if (strlen($raw) > 8_000_000) fail(413, 'Too large.');
$in = json_decode($raw, true);
if (!is_array($in) || !is_array($in['entries'] ?? null) || !is_array($in['sites'] ?? null)) fail(400, 'Bad data.');

// The .php suffix and first line stop the data being read over the web.
const GUARD = "<?php exit; ?>\n";
$path = $config['data_file'] ?? __DIR__ . '/data.json.php';
$file = fopen($path, 'c+');
if (!$file || !flock($file, LOCK_EX)) fail(500, 'Cannot open data file.');
$text = stream_get_contents($file);
$data = $text === '' ? ['entries' => [], 'sites' => []] : json_decode(substr($text, strlen(GUARD)), true);
if (!is_array($data)) fail(500, 'Data file is damaged.');

foreach (['entries', 'sites'] as $kind) {
    foreach ($in[$kind] as $id => $theirs) {
        if (!is_array($theirs) || !is_numeric($theirs['updatedAt'] ?? null)) continue;
        $mine = $data[$kind][$id] ?? null;
        $winner = (!$mine || $theirs['updatedAt'] > $mine['updatedAt']) ? $theirs : $mine;
        if ($kind === 'entries') {
            $history = [];
            foreach (array_merge($mine['history'] ?? [], $theirs['history'] ?? []) as $h) {
                $history[$h['at'] . '|' . $h['action']] = $h;
            }
            usort($history, fn($a, $b) => $a['at'] <=> $b['at']);
            $winner['history'] = $history;
        }
        $data[$kind][$id] = $winner;
    }
}

$out = json_encode(['entries' => (object) $data['entries'], 'sites' => (object) $data['sites']]);
rewind($file);
ftruncate($file, 0);
if (fwrite($file, GUARD . $out) === false) fail(500, 'Cannot save.');
fclose($file);
echo $out;
