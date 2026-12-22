<?php

namespace Tests\Feature;

use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

final class BrowserPolicyTest extends TestCase
{
    private const PREFLIGHT = [
        'Origin' => 'http://localhost:5173',
        'Access-Control-Request-Method' => 'POST',
        'Access-Control-Request-Headers' => 'content-type,x-mallverse-csrf',
    ];

    public function test_exact_credentialed_origins_on_auth_paths_only(): void
    {
        foreach (['http://localhost:5173', 'http://127.0.0.1:5173'] as $origin) {
            $this->options('/api/v1/auth/login', [], ['Origin' => $origin] + self::PREFLIGHT)
                ->assertOk()->assertContent('OK')
                ->assertHeader('Access-Control-Allow-Origin', $origin)
                ->assertHeader('Access-Control-Allow-Credentials', 'true')
                ->assertHeader('Access-Control-Allow-Methods', 'GET, POST')
                ->assertHeader('Access-Control-Allow-Headers', 'Accept, Accept-Language, Content-Language, Content-Type, X-MallVerse-CSRF')
                ->assertHeader('Access-Control-Max-Age', '600')
                ->assertHeaderMissing('X-Request-ID');

            $this->get('/api/v1/auth/missing', ['Origin' => $origin])
                ->assertNotFound()->assertHeader('Access-Control-Allow-Origin', $origin)
                ->assertHeader('Access-Control-Allow-Credentials', 'true')
                ->assertHeaderMissing('Access-Control-Expose-Headers')->assertHeader('X-Request-ID');
            $this->get('/api/v1/health/live', ['Origin' => $origin])
                ->assertOk()->assertHeaderMissing('Access-Control-Allow-Origin');
        }
    }

    public static function denied(): array
    {
        return [
            ['Origin', 'http://localhost:5173.invalid', 'origin'],
            ['Origin', 'null', 'origin'],
            ['Access-Control-Request-Method', 'DELETE', 'method'],
            ['Access-Control-Request-Headers', 'content-type,X-Unapproved', 'headers'],
            ['Access-Control-Request-Private-Network', 'true', 'private-network'],
        ];
    }

    #[DataProvider('denied')]
    public function test_disallowed_preflight(string $header, string $value, string $reason): void
    {
        $response = $this->options('/api/v1/auth/login', [], [$header => $value] + self::PREFLIGHT);
        $response->assertBadRequest()->assertContent('Disallowed CORS '.$reason);
        if ($reason === 'origin') {
            $response->assertHeaderMissing('Access-Control-Allow-Origin');
        }
    }

    public function test_denied_origin_gets_a_problem_without_origin_reflection(): void
    {
        $response = $this->get('/api/v1/auth/missing', ['Origin' => 'https://untrusted.example']);
        $response->assertForbidden()->assertHeaderMissing('Access-Control-Allow-Origin')
            ->assertHeader('Content-Type', 'application/problem+json')
            ->assertJsonPath('code', 'origin_denied')
            ->assertJsonPath('request_id', $response->headers->get('X-Request-ID'));
    }
}
