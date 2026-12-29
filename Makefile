BASE_FILE := $(shell npm ls --parseable --silent "@mrpelz/boilerplate-node" 2>/dev/null)

include $(BASE_FILE)/Makefile

PACKAGE_LOCK_LINT_ARGS := $(PACKAGE_LOCK_LINT_ARGS) git.i.wurstsalat.cloud

.PHONY: .PHONY \
	util_generate_openapi \
	util_generate_openapi_build \
	util_generate_openapi_run

NODE := $(NODE) --env-file=.env

# src/testing starts the built application, which does not inherit LOG_LEVEL
check_test watch_test: export LOG_LEVEL = silent
check_test watch_test: transform_build

util_generate_openapi: \
	util_generate_openapi_build \
	util_generate_openapi_run \
	util_clear

util_generate_openapi_build:
	tsc --noEmit false --project tsconfig.json

util_generate_openapi_run:
	$(NODE) "dist/openapi/generate.js"
