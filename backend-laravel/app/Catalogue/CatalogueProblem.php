<?php

namespace App\Catalogue;

use App\Http\ApiProblem;
use Illuminate\Contracts\Debug\ShouldntReport;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use RuntimeException;

final class CatalogueProblem extends RuntimeException implements ShouldntReport
{
    public function __construct(private readonly string $problem, string $title, int $status = 422)
    {
        parent::__construct($title, $status);
    }

    public static function invalid(string $title = 'Unprocessable Content'): self
    {
        return new self('invalid_request', $title);
    }

    public static function missing(string $resource): self
    {
        return new self($resource.'_not_found', ucfirst($resource).' not found.', 404);
    }

    public function render(Request $request): JsonResponse
    {
        return ApiProblem::response($request, $this->getCode(), $this->problem, $this->getMessage());
    }
}
