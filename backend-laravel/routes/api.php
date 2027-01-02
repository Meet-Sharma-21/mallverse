<?php

use App\Http\Controllers\CatalogueController;
use App\Http\Controllers\CustomerAccountController;
use App\Http\Controllers\CustomerCheckoutController;
use App\Http\Controllers\CustomerController;
use App\Http\Controllers\CustomerShoppingController;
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

Route::prefix('v1/auth')->controller(CustomerController::class)->group(function (): void {
    Route::post('register', 'register');
    Route::post('login', 'login');
    Route::post('otp/request', 'requestOtp');
    Route::post('otp/verify', 'verifyOtp');
    Route::post('logout', 'logout');
    Route::get('me', 'me');
});

Route::prefix('v1/account')->controller(CustomerAccountController::class)->group(function (): void {
    Route::get('profile', 'profile');
    Route::patch('profile', 'updateProfile');
    Route::get('addresses', 'addresses');
    Route::post('addresses', 'createAddress');
    Route::patch('addresses/{address}', 'updateAddress');
    Route::delete('addresses/{address}', 'deleteAddress');
    Route::patch('addresses/{address}/default', 'setDefaultAddress');
});

Route::prefix('v1/account/shopping')->controller(CustomerShoppingController::class)->group(function (): void {
    Route::get('/', 'show');
    Route::post('bag/items', 'addBagItem');
    Route::patch('bag/items/{listing}', 'updateBagItem');
    Route::delete('bag/items/{listing}', 'removeBagItem');
    Route::post('wishlist/items', 'addWishlistItem');
    Route::delete('wishlist/items/{listing}', 'removeWishlistItem');
    Route::post('wishlist/items/{listing}/move-to-bag', 'moveWishlistToBag');
    Route::post('merge', 'merge');
});

Route::prefix('v1/account')->controller(CustomerCheckoutController::class)->group(function (): void {
    Route::post('checkout/delivery-options', 'deliveryOptions');
    Route::post('checkout/preview', 'preview');
    Route::post('orders', 'placeOrder');
    Route::get('orders', 'listOrders');
    Route::get('orders/{id}', 'getOrder');
    Route::get('orders/{id}/tracking', 'tracking');
    Route::post('orders/{id}/cancel', 'cancelOrder');
});
