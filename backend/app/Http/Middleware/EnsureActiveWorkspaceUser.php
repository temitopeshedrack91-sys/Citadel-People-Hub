<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Laravel\Sanctum\PersonalAccessToken;
use Symfony\Component\HttpFoundation\Response;

/**
 * Blocks inactive, suspended, rejected, or pending-approval user accounts from
 * accessing any authenticated HR API endpoint even if a cached token exists.
 */
class EnsureActiveWorkspaceUser
{
    public function handle(Request $request, Closure $next): Response
    {
        $user = $request->user();

        if ($user !== null) {
            $regStatus = (string) ($user->registration_status ?? 'active');
            $isActive = $user->is_active === null ? true : (bool) $user->is_active;
            if (! $isActive || $regStatus !== 'active') {
                $token = $user->currentAccessToken();
                if ($token instanceof PersonalAccessToken) {
                    $token->delete();
                }

                $message = $regStatus === 'pending_approval'
                    ? 'Your workspace account is pending HR verification and approval.'
                    : 'Your workspace account is inactive or suspended. Please contact HR.';

                return response()->json([
                    'message' => $message,
                    'error' => 'Unauthorized',
                ], 401);
            }
        }

        return $next($request);
    }
}
