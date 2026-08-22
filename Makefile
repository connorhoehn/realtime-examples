# WebSocket Gateway Makefile

# Service Configuration
SERVICE_TYPE ?= full
CONFIG_FILE = config/$(SERVICE_TYPE)-service.env

# Default target
.PHONY: help
help: ## Show this help message
	@echo "WebSocket Gateway Development Commands"
	@echo "======================================"
	@echo ""
	@awk 'BEGIN {FS = ":.*##"} /^[a-zA-Z_-]+:.*##/ { printf "  %-25s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

# Local development
.PHONY: dev-local
dev-local: ## Start self-contained local environment (Redis included, no AWS or env vars needed)
	docker compose -f docker-compose.local.yml up --build

.PHONY: dev-local-stop
dev-local-stop: ## Stop the local dev environment
	docker compose -f docker-compose.local.yml down

.PHONY: dev
dev: ## Start local development environment
	@echo "Starting $(SERVICE_TYPE) service in development mode..."
	SERVICE_TYPE=$(SERVICE_TYPE) docker compose --env-file $(CONFIG_FILE) up --build

.PHONY: dev-detached
dev-detached: ## Start local development environment in background
	@echo "Starting $(SERVICE_TYPE) service in background..."
	SERVICE_TYPE=$(SERVICE_TYPE) docker compose --env-file $(CONFIG_FILE) up -d --build

.PHONY: dev-logs
dev-logs: ## Show logs from local development environment
	docker compose logs -f realtime-examples

.PHONY: dev-stop
dev-stop: ## Stop local development environment
	docker compose down

.PHONY: dev-clean
dev-clean: ## Stop and remove all containers, networks, and volumes
	docker compose down -v --remove-orphans
	docker system prune -f

# Building
.PHONY: build
build: ## Build Docker image locally
	docker build -t realtime-examples:latest .

.PHONY: install
install: ## Install dependencies
	npm install

.PHONY: clean
clean: ## Clean build artifacts and temporary files
	rm -rf node_modules
	rm -rf dist
	@echo "Clean completed!"

# Quick start
.PHONY: setup
setup: install ## Initial setup - install dependencies
	@echo "Setup complete! Run 'make dev-local' to start local development"

.PHONY: test-local
test-local: dev-detached ## Start local environment and show connection info
	@echo "Waiting for services to start..."
	@sleep 5
	@echo "Services started!"
	@echo "WebSocket Server: ws://localhost:8080"
	@echo "Test connection with: wscat -c ws://localhost:8080"
	@echo "View logs with: make dev-logs"
	@echo "Stop with: make dev-stop"

.PHONY: open-test-client
open-test-client: ## Open test client HTML file in browser
	@echo "Opening WebSocket test client..."
	@open test/clients/test-client.html
