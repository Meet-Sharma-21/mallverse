<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\PostgresConnection;

// The isolated verifier supplies its already guarded connection inside a rollback-only transaction.
final class ForwardProbe extends Migration
{
    public static PostgresConnection $verificationDatabase;

    public function up(): void
    {
        if (self::$verificationDatabase->transactionLevel() < 2) {
            throw new RuntimeException('Missing outer verification transaction.');
        }
        self::$verificationDatabase->statement('CREATE TABLE mallverse_history.forward_probe (id integer)');
    }
}
