<?php

namespace Tests\Feature;

use Tests\TestCase;

class ExampleTest extends TestCase
{
    public function test_default_framework_web_and_up_routes_are_removed(): void
    {
        $this->get('/')->assertStatus(404);
        $this->get('/up')->assertStatus(404);
    }
}
