<?php

namespace App\Customer\Account;

use App\Customer\AuthLimiter;
use App\Customer\AuthProblem;
use App\Customer\CustomerSessions;
use Closure;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use Illuminate\Support\Str;
use SensitiveParameter;
use Throwable;

final readonly class CustomerAccount
{
    private const ADDRESS_LIMIT = 20;

    public function __construct(private Connection $db, private CustomerSessions $sessions) {}

    public function profile(#[SensitiveParameter] ?string $token): array
    {
        return $this->guarded(function () use ($token): array {
            // Check the session against the existing schema before referencing profile columns.
            $customer = $this->customerId($token);
            $row = $this->sessions->activeCustomer($token)
                ->where('c.id', $customer)
                ->select('c.id', 'c.email', 'c.phone_e164', 'c.first_name', 'c.last_name')
                ->selectRaw('c.email_verified_at IS NOT NULL AS email_verified, c.phone_verified_at IS NOT NULL AS phone_verified, c.password_hash IS NOT NULL AS has_password')
                ->first();
            if ($row === null) {
                throw new AuthProblem(401, 'authentication_required');
            }

            return CustomerSessions::identity($row->id, $row->email, $row->phone_e164) + [
                'first_name' => $row->first_name,
                'last_name' => $row->last_name,
                'masked_phone' => null,
                'email_verified' => $row->email_verified,
                'phone_verified' => $row->phone_verified,
                'has_password' => $row->has_password,
            ];
        });
    }

    public function updateProfile(#[SensitiveParameter] ?string $token, #[SensitiveParameter] string $body): array
    {
        return $this->mutate($token, function (string $customer) use ($token, $body): array {
            $this->db->table('mallverse.customers')->where('id', $customer)->update(AccountInput::profile($body));

            return $this->profile($token);
        });
    }

    public function addresses(#[SensitiveParameter] ?string $token): array
    {
        return $this->guarded(fn () => $this->owned($this->customerId($token))
            ->orderByDesc('is_default')->orderBy('created_at')->orderBy('id')
            ->get()->map($this->address(...))->all());
    }

    public function create(#[SensitiveParameter] ?string $token, #[SensitiveParameter] string $body): array
    {
        return $this->mutate($token, function (string $customer) use ($body): array {
            $fields = AccountInput::address($body, create: true);
            $occupied = $this->owned($customer)->pluck('slot')->all();
            $freeSlots = array_diff(range(1, self::ADDRESS_LIMIT), $occupied);
            if ($freeSlots === []) {
                throw new AuthProblem(409, 'address_limit', 'You can save up to 20 delivery addresses.');
            }
            $makeDefault = $occupied === [] || ($fields['is_default'] ?? false);
            if ($makeDefault && $occupied !== []) {
                $this->clearDefault($customer);
            }
            $id = (string) Str::uuid();
            $this->owned($customer)->insert([
                'id' => $id, 'customer_id' => $customer, 'slot' => min($freeSlots), 'is_default' => $makeDefault,
            ] + $fields);

            return $this->address($this->find($customer, $id));
        });
    }

    public function update(#[SensitiveParameter] ?string $token, string $id, #[SensitiveParameter] string $body): array
    {
        return $this->mutate($token, function (string $customer) use ($id, $body): array {
            $address = $this->find($customer, $id);
            $this->owned($customer)->where('id', $address->id)
                ->update(AccountInput::address($body, create: false) + ['updated_at' => $this->db->raw('statement_timestamp()')]);

            return $this->address($this->find($customer, $address->id));
        });
    }

    public function setDefault(#[SensitiveParameter] ?string $token, string $id): array
    {
        return $this->mutate($token, function (string $customer) use ($id): array {
            $address = $this->find($customer, $id);
            if (! $address->is_default) {
                $this->clearDefault($customer);
                $this->markDefault($customer, $address->id);
                $address = $this->find($customer, $address->id);
            }

            return $this->address($address);
        });
    }

    public function delete(#[SensitiveParameter] ?string $token, string $id): void
    {
        $this->mutate($token, function (string $customer) use ($id): void {
            $address = $this->find($customer, $id);
            $this->owned($customer)->where('id', $address->id)->delete();
            if ($address->is_default) {
                $replacement = $this->owned($customer)->orderBy('created_at')->orderBy('id')->value('id');
                if ($replacement !== null) {
                    $this->markDefault($customer, $replacement);
                }
            }
        });
    }

    private function customerId(#[SensitiveParameter] ?string $token): string
    {
        $id = $this->sessions->activeCustomer($token)->value('c.id');

        return $id ?? throw new AuthProblem(401, 'authentication_required');
    }

    private function mutate(#[SensitiveParameter] ?string $token, Closure $work): mixed
    {
        return $this->guarded(function () use ($token, $work): mixed {
            $customer = $this->customerId($token);
            AuthLimiter::accountMutation($customer);

            return $this->db->transaction(function () use ($token, $customer, $work): mixed {
                $this->db->statement("SET LOCAL lock_timeout = '2s'");
                $this->db->statement("SET LOCAL statement_timeout = '5s'");
                // Lock the parent even when it has no addresses. The names grant permits this row lock.
                $locked = $this->sessions->activeCustomer($token)->where('c.id', $customer)
                    ->lock('FOR NO KEY UPDATE OF c')->value('c.id');
                if ($locked !== $customer || $this->customerId($token) !== $customer) {
                    throw new AuthProblem(401, 'authentication_required');
                }

                return $work($customer);
            });
        });
    }

    private function guarded(Closure $work): mixed
    {
        try {
            return $work();
        } catch (AuthProblem $error) {
            throw $error;
        } catch (Throwable) {
            // Avoid exposing PDO messages, bindings or address data to API clients or diagnostics.
            throw new AuthProblem(503, 'service_not_ready', 'Customer account service is not ready.');
        }
    }

    private function owned(string $customer): Builder
    {
        return $this->db->table('mallverse.customer_addresses')->where('customer_id', $customer);
    }

    private function find(string $customer, string $id): object
    {
        $row = Str::isUuid($id) ? $this->owned($customer)->where('id', $id)->first() : null;

        return $row ?? throw new AuthProblem(404, 'address_not_found');
    }

    private function clearDefault(string $customer): void
    {
        $this->owned($customer)->where('is_default', true)->update([
            'is_default' => false, 'updated_at' => $this->db->raw('statement_timestamp()'),
        ]);
    }

    private function markDefault(string $customer, string $id): void
    {
        $this->owned($customer)->where('id', $id)->update([
            'is_default' => true, 'updated_at' => $this->db->raw('statement_timestamp()'),
        ]);
    }

    private function address(#[SensitiveParameter] object $row): array
    {
        $result = array_intersect_key((array) $row, array_flip([
            'id', 'recipient_name', 'mobile', 'house_number', 'street', 'locality', 'landmark', 'city',
            'state', 'pin_code', 'country_code', 'is_default', 'created_at', 'updated_at',
        ]));
        $result['masked_mobile'] = '+91 ••••• ••'.substr($row->mobile, -3);
        foreach (['created_at', 'updated_at'] as $field) {
            $result[$field] = (new DateTimeImmutable($row->{$field}))->setTimezone(new DateTimeZone('UTC'))->format(DATE_ATOM);
        }

        return $result;
    }
}
