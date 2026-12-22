<?php

namespace App\Http;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;
use PDOException;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Throwable;

final class ApiProblem
{
    public static function render(Throwable $error, Request $request): ?JsonResponse
    {
        if (! $request->is('api', 'api/*')) {
            return null;
        }

        if ($error instanceof ValidationException) {
            return self::response($request, 422, 'invalid_request', 'Unprocessable Content');
        }

        if ($error instanceof PDOException) {
            $state = (string) ($error->errorInfo[0] ?? $error->getCode());
            if (str_starts_with($state, '08') || in_array($state, ['57P01', '57P02', '57P03', '53300'], true)
                || str_contains($error->getMessage(), 'SQLSTATE[08')) {
                return self::response($request, 503, 'service_not_ready', 'Catalogue service is not ready.');
            }
        }

        if ($error instanceof HttpExceptionInterface) {
            $status = $error->getStatusCode();
            $headers = $error->getHeaders();
            $title = Response::$statusTexts[$status] ?? 'HTTP error';

            return self::response($request, $status, "http_$status", $title, $headers);
        }

        return self::response($request, 500, 'internal_error', 'Internal Server Error');
    }

    public static function response(Request $request, int $status, string $code, string $title, array $headers = []): JsonResponse
    {
        return response()->json([
            'type' => 'urn:mallverse:problem:'.$code,
            'title' => $title,
            'status' => $status,
            'code' => $code,
            'request_id' => $request->attributes->get('request_id'),
        ], $status, ['Content-Type' => 'application/problem+json'] + $headers);
    }
}
