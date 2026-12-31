<?php

use App\Customer\AuthProblem;
use App\Customer\Otp\LocalOtpSpool;
use App\Customer\Otp\OtpAuthentication;
use App\Customer\Otp\OtpDelivery;
use App\Customer\Otp\OtpInput;
use App\Customer\Otp\OtpSlotMaintenance;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

return static function ($app, $owner, $runtime, $root, $storage, $pass, $ask, $check, $email, $delivery): void {
    $ip = '192.0.2.21';
    $sendStatus = [];
    for ($i = 0; $i < 11; $i++) {
        $input = $i % 2 ? ['channel' => 'mobile', 'identity' => '+91911111111'.$i] : $email('address-'.$i);
        $sendStatus[] = $ask($input, $ip)[0];
    }
    $pass($sendStatus === [...array_fill(0, 10, 202), 429], 'ten address sends across both channels');

    $verifyStatus = [];
    for ($i = 0; $i < 61; $i++) {
        $verifyStatus[] = $check($email('verify-address-'.$i), (string) Str::uuid(), '000000', $ip)[0];
    }
    $pass($verifyStatus === [...array_fill(0, 60, 401), 429], 'sixty address verification submissions');

    $broken = new class implements OtpDelivery
    {
        public function deliver(string $id, string $channel, #[SensitiveParameter] string $destination, #[SensitiveParameter] string $code, int $expires): void
        {
            throw new RuntimeException("$destination $code");
        }

        public function discard(string $id): void {}
    };
    $app->instance(OtpDelivery::class, $broken);
    Log::spy();
    $input = $email('failed-delivery');
    $failedIds = [];
    for ($i = 0; $i < 3; $i++) {
        $result = $ask($input, '192.0.2.23');
        $slot = $owner->table('mallverse.otp_challenges')->whereNotNull('invalidated_at')->latest('issued_at')->first();
        $failedIds[] = $slot->challenge_id;
        $pass($result[0] === 503 && $result[1]['code'] === 'service_not_ready'
            && ! str_contains(json_encode($result[1]), $input['identity']) && count($result[1]) === 5
            && $slot->invalidated_at !== null, 'failed delivery is invalidated and redacted');
        $owner->update("UPDATE mallverse.otp_challenges SET issued_at=now()-interval '31 seconds',
            expires_at=now()+interval '269 seconds',resend_after=now()-interval '1 second' WHERE challenge_id=?", [$slot->challenge_id]);
    }
    $pass(count(array_unique($failedIds)) === 3 && $ask($input, '192.0.2.23')[0] === 429, 'failed delivery never refunds send quotas');
    Log::shouldNotHaveReceived('error');
    Log::shouldNotHaveReceived('warning');
    $pass(true, 'delivery exceptions with sensitive text do not reach the API logger');
    $app->instance(OtpDelivery::class, $delivery);

    $original = $ask($email('failed-commit'), '192.0.2.24')[1]['challenge_id'];
    $owner->update("UPDATE mallverse.otp_challenges SET issued_at=now()-interval '31 seconds',
        expires_at=now()+interval '269 seconds',resend_after=now()-interval '1 second' WHERE challenge_id=?", [$original]);
    $recorder = new class($delivery) implements OtpDelivery
    {
        public ?string $published = null;

        public function __construct(private OtpDelivery $delegate) {}

        public function deliver(string $id, string $channel, #[SensitiveParameter] string $destination, #[SensitiveParameter] string $code, int $expires): void
        {
            $this->delegate->deliver($id, $channel, $destination, $code, $expires);
            $this->published = $id;
        }

        public function discard(string $id): void
        {
            $this->delegate->discard($id);
        }
    };
    $owner->unprepared(<<<'SQL'
        CREATE FUNCTION mallverse.reject_otp_commit() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'Synthetic deferred constraint failure'; END; $$;
        CREATE CONSTRAINT TRIGGER otp_commit_fixture AFTER UPDATE ON mallverse.otp_challenges
            DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION mallverse.reject_otp_commit();
        SQL);
    $app->instance(OtpDelivery::class, $recorder);
    try {
        $reply = $ask($email('failed-commit') + ['challenge_id' => $original], '192.0.2.24');
        $pass($reply[0] === 503 && $recorder->published !== null && $delivery->code($recorder->published) === null
            && $delivery->code($original) !== null
            && $owner->table('mallverse.otp_challenges')->where('challenge_id', $original)->exists(),
            'failed database commit preserves the old message and discards the uncommitted replacement');
    } finally {
        $owner->unprepared('DROP TRIGGER otp_commit_fixture ON mallverse.otp_challenges; DROP FUNCTION mallverse.reject_otp_commit();');
        $app->instance(OtpDelivery::class, $delivery);
    }

    $file = $storage.'/app/private/otp-testing/otp.json';
    $raw = file_get_contents($file);
    file_put_contents($file, '{');
    try {
        $bad = $ask($email('bad-limiter'), '192.0.2.25');
        $pass($bad[0] === 503 && $bad[1]['code'] === 'service_not_ready'
            && $check($email('bad-limiter'), (string) Str::uuid(), '000000', '192.0.2.25')[0] === 503, 'corrupt durable state fails closed for both endpoints');
    } finally {
        file_put_contents($file, $raw);
    }

    $ledger = json_decode($raw, true, 8, JSON_THROW_ON_ERROR);
    $already = count($ledger['buckets']['send-global']['global']);
    $status = [];
    for ($i = 0; $i <= 120 - $already; $i++) {
        $status[] = $ask($email('global-'.$i), '198.51.100.'.($i + 1))[0];
    }
    $pass($status === [...array_fill(0, 120 - $already, 202), 429], 'one global budget charges every admitted send up to 120');

    $count = $owner->table('mallverse.otp_challenges')->count();
    $owner->insert(<<<'SQL'
        INSERT INTO mallverse.otp_challenges
            (channel,identity_key,purpose,challenge_id,code_digest,key_version,issued_at,expires_at,resend_after,remaining_attempts)
        SELECT 'email',sha256(convert_to('capacity/'||i,'UTF8')),'authenticate',gen_random_uuid(),
            sha256(convert_to('code/'||i,'UTF8')),1,
            statement_timestamp()-interval '10 minutes',statement_timestamp()-interval '5 minutes',
            statement_timestamp()-interval '570 seconds',5
        FROM generate_series(1,?::int) AS i
        SQL, [1000 - $count]);
    $pass($ask($email('capacity'), '192.0.2.26')[0] === 503
        && $owner->table('mallverse.otp_challenges')->count() === 1000, 'full challenge slot capacity fails closed');
    try {
        OtpSlotMaintenance::prune($runtime, 10);
        $pass(false, 'runtime denied database maintenance');
    } catch (AuthProblem) {
        $pass($owner->table('mallverse.otp_challenges')->count() === 1000, 'runtime denied database maintenance');
    }
    $active = $owner->table('mallverse.otp_challenges')->whereRaw('expires_at > now()')->count();
    $pass(OtpSlotMaintenance::prune($owner, 10) === 10
        && $owner->table('mallverse.otp_challenges')->count() === 990
        && $owner->table('mallverse.otp_challenges')->whereRaw('expires_at > now()')->count() === $active,
        'authorized maintenance prunes only expired rows in a bounded batch');

    $spoolPath = $root.'/otp-spool';
    mkdir($spoolPath, 0700);
    $spool = new LocalOtpSpool($spoolPath);
    $message = (string) Str::uuid();
    $spool->deliver($message, 'email', 'never-stored@example.com', '000123', time() + 60);
    $path = $spoolPath.'/'.$message.'.json';
    $pass((fileperms($path) & 0777) === 0600 && ! str_contains(file_get_contents($path), 'never-stored')
        && $spool->take($message) === '000123' && $spool->take($message) === null, 'owner-only spool retrieval removes the exact message and stores no raw destination');
    file_put_contents($path.'.pending', '[');
    $spool->deliver($message, 'email', 'never-stored@example.com', '000123', time() + 60);
    $pass(! file_exists($path.'.pending') && $spool->take($message) === '000123',
        'interrupted staging file is removed without blocking the spool');
    $spool->deliver($message, 'email', 'never-stored@example.com', '000321', time() - 1);
    $spool->purgeExpired();
    $pass(! file_exists($path) && $spool->take($message) === null, 'expired spool entry is purged');
    symlink('/dev/null', $path);
    try {
        $spool->take($message);
        $pass(false, 'spool rejects symlink');
    } catch (AuthProblem) {
        $pass(is_link($path), 'spool rejects symlink');
    } finally {
        unlink($path);
    }
    chmod($spoolPath, 0755);
    try {
        $spool->take($message);
        $pass(false, 'spool rejects unsafe directory permissions');
    } catch (AuthProblem) {
        $pass(true, 'spool rejects unsafe directory permissions');
    } finally {
        chmod($spoolPath, 0700);
    }

    foreach (['production', 'staging'] as $environment) {
        $app->instance('env', $environment);
        foreach (['fake', 'spool'] as $adapter) {
            config(['otp.delivery' => $adapter, 'otp.spool_directory' => $spoolPath]);
            try {
                $app->make(OtpAuthentication::class)->issue(OtpInput::parse('{"channel":"email","identity":"blocked@example.com"}', false), '192.0.2.27');
                $pass(false, "$environment delivery rejects $adapter");
            } catch (AuthProblem $e) {
                $pass($e->getCode() === 503, "$environment delivery rejects $adapter");
            }
        }
    }
    $app->instance('env', 'testing');
};
