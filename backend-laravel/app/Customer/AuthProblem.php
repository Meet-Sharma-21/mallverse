<?php

namespace App\Customer;

use App\Http\ApiProblem;
use Illuminate\Contracts\Debug\ShouldntReport;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use RuntimeException;
use Symfony\Component\HttpFoundation\Response;

final class AuthProblem extends RuntimeException implements ShouldntReport
{
    public function __construct(
        int $status,
        private readonly string $problem,
        ?string $title = null,
        private readonly array $headers = [],
    ) {
        parent::__construct($title ?? Response::$statusTexts[$status], $status);
    }

    public static function invalid(): self
    {
        return new self(422, 'invalid_request', 'Unprocessable Content');
    }

    public static function credentials(): self
    {
        return new self(401, 'invalid_credentials', 'Invalid email or password.');
    }

    public static function limited(int $seconds): self
    {
        return new self(429, 'rate_limited', headers: ['Retry-After' => (string) $seconds]);
    }

    public static function otp(): self
    {
        return new self(401, 'invalid_otp', 'The verification code could not be accepted.');
    }

    public static function unavailable(): self
    {
        return new self(503, 'service_not_ready', 'Authentication service is not ready.');
    }

    public function render(Request $request): JsonResponse
    {
        return ApiProblem::response($request, $this->getCode(), $this->problem, $this->getMessage(), $this->headers);
    }
}
