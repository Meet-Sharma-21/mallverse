<?php

namespace App\Customer\Otp;

use App\Customer\AuthProblem;
use Closure;
use SensitiveParameter;

final readonly class LocalOtpSpool implements OtpDelivery
{
    public function __construct(private string $directory) {}

    public static function configured(): self
    {
        $directory = config('otp.spool_directory');
        if (! app()->environment('local') || config('otp.delivery') !== 'spool' || ! is_string($directory)) {
            throw AuthProblem::unavailable();
        }

        $spool = new self($directory);
        $spool->checkDirectory();

        return $spool;
    }

    public function deliver(string $id, string $channel, #[SensitiveParameter] string $destination, #[SensitiveParameter] string $code, int $expires): void
    {
        $this->locked(function () use ($id, $code, $expires): void {
            $this->sweep();
            $path = $this->path($id);
            if ($this->exists($path)) {
                throw AuthProblem::unavailable();
            }
            $pending = $path.'.pending';
            $file = $this->create($pending);
            if ($file === false) {
                throw AuthProblem::unavailable();
            }
            try {
                $this->checkFile($pending, $file);
                $payload = json_encode([$code, $expires], JSON_THROW_ON_ERROR);
                if (fwrite($file, $payload) !== strlen($payload) || ! fflush($file) || ! fsync($file)) {
                    throw AuthProblem::unavailable();
                }
                $this->checkFile($pending, $file);
                if (! @rename($pending, $path)) {
                    throw AuthProblem::unavailable();
                }
            } finally {
                fclose($file);
                $this->remove($pending);
            }
        });
    }

    public function discard(string $id): void
    {
        $this->locked(fn () => $this->remove($this->path($id)));
    }

    public function take(string $id): ?string
    {
        return $this->locked(function () use ($id): ?string {
            $this->sweep();
            $path = $this->path($id);
            $entry = $this->read($path);
            if ($entry === null) {
                return null;
            }
            $this->remove($path);

            return $entry[1] > time() ? $entry[0] : null;
        });
    }

    public function purgeExpired(): void
    {
        $this->locked($this->sweep(...));
    }

    private function path(string $id): string
    {
        if (! OtpInput::validId($id)) {
            throw AuthProblem::invalid();
        }

        return $this->directory.'/'.strtolower($id).'.json';
    }

    private function sweep(): void
    {
        $count = 0;
        foreach (new \FilesystemIterator($this->directory) as $file) {
            if ($file->getFilename() === '.lock') {
                continue;
            }
            $name = $file->getFilename();
            if (! preg_match('/\A([0-9a-f-]+)\.json(\.pending)?\z/', $name, $parts)
                || ! OtpInput::validId($parts[1])) {
                throw AuthProblem::unavailable();
            }
            if (isset($parts[2])) {
                // With the spool lock held, a staging file can only belong to an interrupted writer.
                $this->remove($file->getPathname());

                continue;
            }
            if (++$count > 1000) {
                throw AuthProblem::unavailable();
            }
            $entry = $this->read($file->getPathname());
            if ($entry !== null && $entry[1] <= time()) {
                $this->remove($file->getPathname());
            }
        }
    }

    private function read(string $path): ?array
    {
        if (! $this->exists($path)) {
            return null;
        }
        $this->checkFile($path);
        $file = @fopen($path, 'rneb');
        if ($file === false) {
            throw AuthProblem::unavailable();
        }
        try {
            $this->checkFile($path, $file);
            $raw = stream_get_contents($file, 256);
            $data = is_string($raw) ? json_decode($raw, true) : null;
            if (! is_array($data) || ! array_is_list($data) || count($data) !== 2 || ! is_string($data[0])
                || ! preg_match('/\A[0-9]{6}\z/', $data[0]) || ! is_int($data[1])) {
                throw AuthProblem::unavailable();
            }

            return $data;
        } finally {
            fclose($file);
        }
    }

    private function exists(string $path): bool
    {
        clearstatcache(true, $path);
        if (@lstat($path) !== false) {
            return true;
        }
        $entries = @scandir($this->directory);
        if ($entries === false || in_array(basename($path), $entries, true)) {
            throw AuthProblem::unavailable();
        }

        return false;
    }

    private function remove(string $path): void
    {
        if ($this->exists($path)) {
            $this->checkFile($path);
            if (! @unlink($path)) {
                throw AuthProblem::unavailable();
            }
        }
    }

    private function checkDirectory(): void
    {
        $entry = $this->directory;
        clearstatcache(true);
        if ($entry === '/' || realpath($entry) !== $entry) {
            throw AuthProblem::unavailable();
        }
        $uid = posix_geteuid();
        $home = posix_getpwuid($uid)['dir'] ?? null;
        $excluded = [@stat(base_path('..')), @stat(public_path())];
        if (! is_string($home) || in_array(false, $excluded, true)) {
            throw AuthProblem::unavailable();
        }
        foreach (['mallverse-backups', 'mallverse-recovery', 'mallverse-deferred-work'] as $backupDirectory) {
            $directory = @stat($home.'/'.$backupDirectory);
            if ($directory !== false) {
                $excluded[] = $directory;
            }
        }
        for ($path = $entry; ; $path = dirname($path)) {
            $stat = @lstat($path);
            if ($stat === false || ($stat['mode'] & 0170000) !== 0040000
                || ! in_array($stat['uid'], [0, $uid], true)
                || ($path === $entry && ($stat['uid'] !== $uid || ($stat['mode'] & 07777) !== 0700))
                || (($stat['mode'] & 0022) !== 0 && ! ($stat['uid'] === 0 && ($stat['mode'] & 01000) !== 0))) {
                throw AuthProblem::unavailable();
            }
            foreach ($excluded as $protected) {
                if ($stat['dev'] === $protected['dev'] && $stat['ino'] === $protected['ino']) {
                    throw AuthProblem::unavailable();
                }
            }
            $this->checkMacAcl($path);
            if ($path === '/') {
                break;
            }
        }
    }

    private function checkMacAcl(string $path): void
    {
        if (PHP_OS_FAMILY !== 'Darwin') {
            return;
        }
        $process = proc_open(['/bin/ls', '-blde', $path], [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'],
            2 => ['file', '/dev/null', 'w']], $pipes);
        if ($process === false) {
            throw AuthProblem::unavailable();
        }
        $listing = stream_get_contents($pipes[1], 4096);
        fclose($pipes[1]);
        if (proc_close($process) !== 0 || ! is_string($listing) || $listing === '' || strlen($listing) >= 4096) {
            throw AuthProblem::unavailable();
        }
        preg_match_all('/^\s*\d+: (.*)$/m', $listing, $entries);
        foreach ($entries[1] as $rule) {
            if (! preg_match('/^\S+(?:\s+inherited)?\s+deny\s+/', $rule)) {
                throw AuthProblem::unavailable();
            }
        }
    }

    private function checkFile(string $path, mixed $handle = null): void
    {
        clearstatcache(true, $path);
        $stat = @lstat($path);
        $opened = $handle === null ? $stat : fstat($handle);
        if ($stat === false || $opened === false || $stat['uid'] !== posix_geteuid() || $stat['nlink'] !== 1
            || ($stat['mode'] & 0177777) !== 0100600 || $stat['size'] >= 256
            || $stat['dev'] !== $opened['dev'] || $stat['ino'] !== $opened['ino']) {
            throw AuthProblem::unavailable();
        }
        $this->checkMacAcl($path);
    }

    private function create(string $path): mixed
    {
        $old = umask(0077);
        try {
            return @fopen($path, 'x+b');
        } finally {
            umask($old);
        }
    }

    private function locked(Closure $work): mixed
    {
        $this->checkDirectory();
        $path = $this->directory.'/.lock';
        $file = $this->exists($path) ? false : $this->create($path);
        if ($file === false) {
            $this->checkFile($path);
            $file = @fopen($path, 'r+neb');
        }
        if ($file === false) {
            throw AuthProblem::unavailable();
        }
        try {
            $this->checkFile($path, $file);
            if (! flock($file, LOCK_EX | LOCK_NB)) {
                throw AuthProblem::unavailable();
            }

            return $work();
        } finally {
            fclose($file);
        }
    }
}
