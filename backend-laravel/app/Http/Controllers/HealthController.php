<?php

namespace App\Http\Controllers;

use App\Http\ApiProblem;
use App\Services\CatalogueReadiness;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

final class HealthController extends Controller
{
    public function live(): JsonResponse
    {
        return response()->json(['status' => 'live']);
    }

    public function ready(Request $request, CatalogueReadiness $catalogue): JsonResponse
    {
        if (! $catalogue->isReady()) {
            return ApiProblem::response($request, 503, 'service_not_ready', 'Catalogue service is not ready.');
        }

        return response()->json(['status' => 'ready']);
    }
}
