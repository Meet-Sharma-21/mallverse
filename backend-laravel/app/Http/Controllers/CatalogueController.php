<?php

namespace App\Http\Controllers;

use App\Catalogue\CatalogueInput;
use App\Catalogue\CatalogueQueries;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

final class CatalogueController extends Controller
{
    public function __construct(private readonly CatalogueQueries $catalogue) {}

    private function catalogueResponse(array $payload): JsonResponse
    {
        // Only the app's bounded memory cache may reuse these public results.
        // Vary: * never matches. Set Expires before removing Symfony's computed default.
        $response = response()->json($payload, 200, [
            'Vary' => '*',
            'Expires' => 'Thu, 01 Jan 1970 00:00:00 GMT',
        ]);
        $response->headers->remove('Cache-Control');

        return $response;
    }

    public function malls(): JsonResponse
    {
        return $this->catalogueResponse($this->catalogue->malls());
    }

    public function floors(string $mall): JsonResponse
    {
        return $this->catalogueResponse($this->catalogue->floors(CatalogueInput::slug($mall)));
    }

    public function stores(Request $request, string $mall): JsonResponse
    {
        return $this->catalogueResponse(
            $this->catalogue->stores(CatalogueInput::slug($mall), ...CatalogueInput::stores($request))
        );
    }

    public function products(Request $request, string $mall): JsonResponse
    {
        return $this->catalogueResponse(
            $this->catalogue->products(CatalogueInput::slug($mall), CatalogueInput::products($request))
        );
    }

    public function detail(string $mall, string $store, string $product_code): JsonResponse
    {
        return $this->catalogueResponse($this->product($mall, $store, $product_code, false));
    }

    public function variants(string $mall, string $store, string $product_code): JsonResponse
    {
        return $this->catalogueResponse($this->product($mall, $store, $product_code, true));
    }

    private function product(string $mall, string $store, string $code, bool $variantsOnly): array
    {
        return $this->catalogue->detail(
            CatalogueInput::slug($mall), CatalogueInput::slug($store),
            CatalogueInput::productCode($code), $variantsOnly,
        );
    }
}
