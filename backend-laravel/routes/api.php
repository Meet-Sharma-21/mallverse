<?php

use App\Http\Controllers\CatalogueController;
use App\Http\Controllers\HealthController;
use Illuminate\Support\Facades\Route;

Route::prefix('v1/health')->group(function (): void {
    Route::get('live', [HealthController::class, 'live']);
    Route::get('ready', [HealthController::class, 'ready']);
});

Route::prefix('v1/malls')->controller(CatalogueController::class)->group(function (): void {
    Route::get('/', 'malls');
    Route::get('{mall}/floors', 'floors');
    Route::get('{mall}/stores', 'stores');
    Route::get('{mall}/products', 'products');
    Route::get('{mall}/stores/{store}/products/{product_code}', 'detail');
    Route::get('{mall}/stores/{store}/products/{product_code}/variants', 'variants');
});
