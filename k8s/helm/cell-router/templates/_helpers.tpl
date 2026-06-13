{{/* Chart name (overridable). */}}
{{- define "cell-router.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/* Fully qualified app name (release-scoped). */}}
{{- define "cell-router.fullname" -}}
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

{{- define "cell-router.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "cell-router.selectorLabels" -}}
app.kubernetes.io/name: {{ include "cell-router.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "cell-router.labels" -}}
helm.sh/chart: {{ include "cell-router.chart" . }}
{{ include "cell-router.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/component: cell-router
{{- end }}

{{/*
Render the shard registry (.Values.registry) as the JSON document the router's
StaticShardRegistry parses from CELL_REGISTRY_JSON. toJson keeps the cells
array shape exactly as the router expects ({cells:[{cellId,wsUrl,drainStatus}]}).
*/}}
{{- define "cell-router.registryJson" -}}
{{- .Values.registry | toJson -}}
{{- end }}
