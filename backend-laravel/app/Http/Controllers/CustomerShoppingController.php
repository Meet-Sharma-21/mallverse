<?php

namespace App\Http\Controllers;

use App\Customer\CustomerSessions;
use App\Customer\Shopping\CustomerShopping;
use App\Customer\Shopping\ShoppingInput;
use Illuminate\Http\Request;

final class CustomerShoppingController extends Controller
{
    public function __construct(private readonly CustomerShopping $shopping) {}

    public function show(Request $request): array
    {
        return $this->shopping->snapshot($this->token($request));
    }

    public function addBagItem(Request $request): array
    {
        return $this->shopping->bagAdd($this->token($request), $request->getContent());
    }

    public function updateBagItem(Request $request, string $listing): array
    {
        return $this->shopping->bagUpdate($this->token($request), $listing, $request->getContent());
    }

    public function removeBagItem(Request $request, string $listing): array
    {
        return $this->shopping->bagRemove($this->token($request), $listing, ShoppingInput::expectedRevisionQuery($request));
    }

    public function addWishlistItem(Request $request): array
    {
        return $this->shopping->wishlistAdd($this->token($request), $request->getContent());
    }

    public function removeWishlistItem(Request $request, string $listing): array
    {
        return $this->shopping->wishlistRemove($this->token($request), $listing, ShoppingInput::expectedRevisionQuery($request));
    }

    public function moveWishlistToBag(Request $request, string $listing): array
    {
        return $this->shopping->wishlistMoveToBag($this->token($request), $listing, $request->getContent());
    }

    public function merge(Request $request): array
    {
        return $this->shopping->merge($this->token($request), $request->getContent());
    }

    private function token(Request $request): ?string
    {
        return CustomerSessions::presented($request->cookies->all());
    }
}
