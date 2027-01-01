BASE_FILE := $(shell npm ls --parseable --silent "@mrpelz/boilerplate-node" 2>/dev/null)

include $(BASE_FILE)/Makefile

PACKAGE_LOCK_LINT_ARGS := $(PACKAGE_LOCK_LINT_ARGS) git.i.wurstsalat.cloud

NODE := $(NODE) --env-file=.env

# src/testing starts the built application, which does not inherit LOG_LEVEL
check_test watch_test: export LOG_LEVEL = silent
check_test watch_test: transform_build
