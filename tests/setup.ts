// Test environment setup: ensure tests do not trigger live external network calls to third-party scrapers by default
delete process.env.BRICKECONOMY_API_KEY;
delete process.env.BRAVE_SEARCH_API_KEY;
