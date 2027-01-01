<?php

namespace App\Http\Controllers;

use App\Customer\Account\CustomerAccount;
use App\Customer\CustomerSessions;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

final class CustomerAccountController extends Controller
{
    public function __construct(private readonly CustomerAccount $account) {}

    public function profile(Request $request): array
    {
        return $this->account->profile($this->token($request));
    }

    public function updateProfile(Request $request): array
    {
        return $this->account->updateProfile($this->token($request), $request->getContent());
    }

    public function addresses(Request $request): array
    {
        return ['addresses' => $this->account->addresses($this->token($request))];
    }

    public function createAddress(Request $request): Response
    {
        return response()->json($this->account->create($this->token($request), $request->getContent()), 201);
    }

    public function updateAddress(Request $request, string $address): array
    {
        return $this->account->update($this->token($request), $address, $request->getContent());
    }

    public function setDefaultAddress(Request $request, string $address): array
    {
        return $this->account->setDefault($this->token($request), $address);
    }

    public function deleteAddress(Request $request, string $address): Response
    {
        $this->account->delete($this->token($request), $address);

        return response()->noContent();
    }

    private function token(Request $request): ?string
    {
        return CustomerSessions::presented($request->cookies->all());
    }
}
