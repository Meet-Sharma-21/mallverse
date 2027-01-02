<?php

namespace App\Http\Controllers;

use App\Customer\Checkout\CheckoutInput;
use App\Customer\Checkout\CustomerCheckout;
use App\Customer\CustomerSessions;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

final class CustomerCheckoutController extends Controller
{
    public function __construct(private readonly CustomerCheckout $checkout) {}

    public function deliveryOptions(Request $request): array
    {
        return $this->checkout->deliveryOptions($this->token($request), $request->getContent(), $request->ip());
    }

    public function preview(Request $request): array
    {
        return $this->checkout->preview($this->token($request), $request->getContent(), $request->ip());
    }

    public function placeOrder(Request $request): Response
    {
        $result = $this->checkout->placeOrder($this->token($request), $request->getContent(), $request->ip());

        return response()->json($result['body'], $result['status']);
    }

    public function listOrders(Request $request): array
    {
        $query = CheckoutInput::listOrdersQuery($request);

        return $this->checkout->listOrders($this->token($request), $query['limit'], $query['cursor'], $request->ip());
    }

    public function getOrder(Request $request, string $id): array
    {
        return $this->checkout->getOrder($this->token($request), $id, $request->ip());
    }

    public function tracking(Request $request, string $id): array
    {
        return $this->checkout->tracking($this->token($request), $id, $request->ip());
    }

    public function cancelOrder(Request $request, string $id): array
    {
        return $this->checkout->cancelOrder($this->token($request), $id, $request->getContent(), $request->ip());
    }

    private function token(Request $request): ?string
    {
        return CustomerSessions::presented($request->cookies->all());
    }
}
