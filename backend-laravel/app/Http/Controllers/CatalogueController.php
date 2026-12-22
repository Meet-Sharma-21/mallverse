<?php

namespace App\Http\Controllers;

use App\Catalogue\CatalogueInput;
use App\Catalogue\CatalogueQueries;
use Illuminate\Http\Request;

final class CatalogueController extends Controller
{
    public function __construct(private readonly CatalogueQueries $catalogue) {}

    public function malls(): array
    {
        return $this->catalogue->malls();
    }

    public function floors(string $mall): array
    {
        return $this->catalogue->floors(CatalogueInput::slug($mall));
    }

    public function stores(Request $request, string $mall): array
    {
        return $this->catalogue->stores(CatalogueInput::slug($mall), ...CatalogueInput::stores($request));
    }

    public function products(Request $request, string $mall): array
    {
        return $this->catalogue->products(CatalogueInput::slug($mall), CatalogueInput::products($request));
    }

    public function detail(string $mall, string $store, string $product_code): array
    {
        return $this->product($mall, $store, $product_code, false);
    }

    public function variants(string $mall, string $store, string $product_code): array
    {
        return $this->product($mall, $store, $product_code, true);
    }

    private function product(string $mall, string $store, string $code, bool $variantsOnly): array
    {
        return $this->catalogue->detail(
            CatalogueInput::slug($mall), CatalogueInput::slug($store),
            CatalogueInput::productCode($code), $variantsOnly,
        );
    }
}
