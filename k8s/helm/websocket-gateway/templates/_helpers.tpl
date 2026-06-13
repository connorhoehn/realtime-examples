{{/*
Expand the name of the chart.
*/}}
{{- define "websocket-gateway.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
We truncate at 63 chars because some Kubernetes name fields are limited to this (by the DNS naming spec).
*/}}
{{- define "websocket-gateway.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Create chart name and version as used by the chart label.
*/}}
{{- define "websocket-gateway.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels

When .Values.cell.cellId is set (non-empty) a `cell: <cellId>` label is
stamped onto EVERY rendered resource (this helper is included in all resource
metadata). This is the cell-architecture Phase-1 bulkhead marker — it lets
observability/metrics slice a multi-cell fleet per cell without changing any
data-plane behaviour. Empty cellId (the default) emits NO cell label, so
existing single-cell deploys render byte-identically.

NOTE: the cell label is intentionally NOT part of selectorLabels — pod/Service
selectors and the Deployment selector are immutable post-create, and adding the
cell label there would (a) break upgrades of pre-cell releases and (b) be
redundant since per-cell isolation already comes from the release-scoped
fullname. The cell label is a *metadata/observability* dimension only.
*/}}
{{- define "websocket-gateway.labels" -}}
helm.sh/chart: {{ include "websocket-gateway.chart" . }}
{{ include "websocket-gateway.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- include "websocket-gateway.cellLabel" . }}
{{- end }}

{{/*
Cell label — emitted only when .Values.cell.cellId is a non-empty string.
Kept as its own helper so it can be reused (and so the empty case produces
zero output, preserving byte-identical renders for non-cell deploys).
*/}}
{{- define "websocket-gateway.cellLabel" -}}
{{- with .Values.cell }}
{{- if .cellId }}
cell: {{ .cellId | quote }}
{{- end }}
{{- end }}
{{- end }}

{{/*
Selector labels
*/}}
{{- define "websocket-gateway.selectorLabels" -}}
app.kubernetes.io/name: {{ include "websocket-gateway.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}
