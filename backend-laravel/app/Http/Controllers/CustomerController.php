<?php

namespace App\Http\Controllers;

use App\Customer\AuthProblem;
use App\Customer\Credentials;
use App\Customer\CustomerSessions;
use App\Customer\Otp\OtpAuthentication;
use App\Customer\Otp\OtpInput;
use Illuminate\Http\Request;
use RuntimeException;
use SensitiveParameter;
use Symfony\Component\HttpFoundation\Cookie;
use Symfony\Component\HttpFoundation\Response;

final class CustomerController extends Controller
{
    public function __construct(private readonly CustomerSessions $sessions) {}

    public function register(Request $request): Response
    {
        $this->sessions->register(Credentials::fromJson($request->getContent()));

        return response()->noContent();
    }

    public function login(Request $request): Response
    {
        $seconds = $this->sessionSeconds();
        [$identity, $token] = $this->sessions->login(
            Credentials::fromJson($request->getContent()), $this->presented($request), $seconds,
        );

        return response()->json($identity)->withCookie($this->cookie($token, time() + $seconds));
    }

    public function requestOtp(Request $request, OtpAuthentication $otp): Response
    {
        $id = $otp->issue(OtpInput::parse($request->getContent(), false), $request->ip());

        return response()->json(['challenge_id' => $id, 'expires_in_seconds' => 300, 'resend_after_seconds' => 30], 202);
    }

    public function verifyOtp(Request $request, OtpAuthentication $otp): Response
    {
        $input = OtpInput::parse($request->getContent(), true);
        try {
            $seconds = $this->sessionSeconds();
        } catch (RuntimeException) {
            throw AuthProblem::unavailable();
        }
        [$identity, $token] = $otp->verify(
            $input, $request->ip(), $this->presented($request), $seconds,
        );

        return response()->json($identity)->withCookie($this->cookie($token, time() + $seconds));
    }

    private function sessionSeconds(): int
    {
        $seconds = filter_var(config('customer.session_seconds'), FILTER_VALIDATE_INT);
        if ($seconds === false || $seconds < 300 || $seconds > 86400) {
            throw new RuntimeException('Invalid customer session lifetime.');
        }

        return $seconds;
    }

    public function logout(Request $request): Response
    {
        $this->sessions->revoke($this->presented($request));

        return response()->noContent()->withCookie($this->cookie(null, 1));
    }

    public function me(Request $request): array
    {
        return $this->sessions->current($this->presented($request));
    }

    private function cookieName(): string
    {
        return config('customer.secure') ? '__Host-mallverse_session' : 'mallverse_session';
    }

    private function presented(Request $request): ?string
    {
        $value = $request->cookies->all()[$this->cookieName()] ?? null;

        return is_string($value) ? $value : null;
    }

    private function cookie(#[SensitiveParameter] ?string $value, int $expires): Cookie
    {
        return new Cookie($this->cookieName(), $value, $expires, path: '/', secure: config('customer.secure'),
            httpOnly: true, sameSite: Cookie::SAMESITE_LAX);
    }
}
