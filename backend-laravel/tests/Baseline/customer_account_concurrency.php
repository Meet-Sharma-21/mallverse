<?php

use Illuminate\Database\PostgresConnection;
use Illuminate\Support\Str;

return static function (
    PostgresConnection $owner,
    PostgresConnection $runtime,
    PostgresConnection $contender,
    Closure $pass,
    Closure $post,
    Closure $list,
    Closure $set,
    Closure $remove,
    Closure $denied,
    array $address,
    string $customer,
    string $token,
): void {
    $insert = <<<'SQL'
        INSERT INTO mallverse.customer_addresses
            (id,customer_id,slot,recipient_name,mobile,house_number,street,locality,city,state,pin_code,country_code,is_default)
        VALUES (?,?,?,'Synthetic fixture','+919000000011','4B','Fixture Street','Fixture Area','Mumbai','Maharashtra','400001','IN',?)
        SQL;
    $first = (string) Str::uuid();
    $contender->beginTransaction();
    try {
        $contender->selectOne('SELECT id FROM mallverse.customers WHERE id=? FOR NO KEY UPDATE', [$customer]);
        $contender->insert($insert, [$first, $customer, 1, true]);
        $pass($post($token, $address)[0] === 503, 'concurrent creation waits on the customer lock even before a first address is visible');
        $contender->commit();
    } finally {
        if ($contender->transactionLevel() > 0) {
            $contender->rollBack();
        }
    }
    [$status, $secondAddress] = $post($token, $address);
    $second = $secondAddress['id'];
    $pass($status === 201 && ! $secondAddress['is_default'] && $list($token)[0]['id'] === $first,
        'creation retry sees the first committed address and preserves its default');

    $contender->beginTransaction();
    try {
        $contender->selectOne('SELECT id FROM mallverse.customers WHERE id=? FOR NO KEY UPDATE', [$customer]);
        $contender->table('mallverse.customer_addresses')->where('id', $first)->update(['is_default' => false]);
        $contender->table('mallverse.customer_addresses')->where('id', $second)->update(['is_default' => true]);
        $pass($set($token, $first)[0] === 503 && $list($token)[0]['id'] === $first,
            'concurrent default change cannot overwrite the locked transaction or expose an uncommitted default');
        $contender->commit();
    } finally {
        if ($contender->transactionLevel() > 0) {
            $contender->rollBack();
        }
    }
    $pass($list($token)[0]['id'] === $second && $set($token, $first)[1]['is_default']
        && count(array_filter($list($token), static fn ($row) => $row['is_default'])) === 1,
        'default retry commits exactly one replacement');

    $before = $list($token);
    $failInsert = true;
    $failPromotion = false;
    $runtime->beforeExecuting(static function (string $sql) use (&$failInsert, &$failPromotion): void {
        if ($failInsert && str_starts_with($sql, 'insert into "mallverse"."customer_addresses"')) {
            $failInsert = false;
            throw new RuntimeException('Injected address insert failure.');
        }
        if ($failPromotion && str_starts_with($sql, 'update "mallverse"."customer_addresses"')) {
            $failPromotion = false;
            throw new RuntimeException('Injected address promotion failure.');
        }
    });
    $pass($post($token, $address + ['is_default' => true])[0] === 503 && ! $failInsert && $list($token) === $before,
        'failed default insertion rolls back clearing the existing default');
    $failPromotion = true;
    $pass($remove($token, $first)[0] === 503 && ! $failPromotion && $list($token) === $before,
        'failed promotion rolls back deleting the default');

    $denied($insert, [(string) Str::uuid(), $customer, 3, true], '23505', 'database rejects a second default address');
    $denied($insert, [(string) Str::uuid(), $customer, 21, false], '23514', 'database rejects slots above the per-customer limit');

    $preferred = $post($token, $address + ['is_default' => true]);
    $pass($preferred[0] === 201 && $list($token)[0]['id'] === $preferred[1]['id'],
        'create can request an atomic default replacement');
    for ($i = 3; $i < 20; $i++) {
        if ($post($token, $address)[0] !== 201) {
            throw new RuntimeException('Could not populate the disposable address limit.');
        }
    }
    $attempt = $post($token, $address + ['is_default' => true]);
    $current = $list($token);
    $pass(count($current) === 20 && $attempt[0] === 409 && $attempt[1]['code'] === 'address_limit'
        && $current[0]['id'] === $preferred[1]['id'], '21st address is rejected without disturbing the default');

    $pass($remove($token, $current[19]['id'])[0] === 204 && $post($token, $address)[0] === 201
        && $owner->table('mallverse.customer_addresses')->where('customer_id', $customer)->count() === 20,
        'an available slot is reusable after deletion');

    $rate = null;
    for ($i = 0; $i < 31; $i++) {
        $result = $set($token, $preferred[1]['id']);
        if ($result[0] === 429) {
            $rate = $result;
            break;
        }
    }
    $pass($rate !== null && $rate[1]['code'] === 'rate_limited' && (int) $rate[2]->get('Retry-After') > 0,
        'authenticated account mutations use durable per-customer rate limits');
};
