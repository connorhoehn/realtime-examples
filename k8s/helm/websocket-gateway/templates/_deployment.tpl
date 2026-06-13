{{/*
Reusable Deployment template for application services (gateway, platform-api).

Expected dict keys:
  root        - $  (chart root context, for include "websocket-gateway.*")
  name        - short suffix appended to fullname, also container name (e.g. "gateway")
  component   - value for app.kubernetes.io/component label (e.g. "gateway")
  image       - dict with repository, tag, pullPolicy
  port        - HTTP container port (int)
  portName    - name for the containerPort (defaults to "http")
  envFromConfigMap - configmap name suffix resolved to {fullname}-{suffix}
  replicas    - replica count
  resources   - resources dict (passed through toYaml)
  probes      - dict: { livenessPath, readinessPath, livenessTimeoutSeconds (default 3),
                livenessFailureThreshold (default 5) }
                (optional; omitted if nil)
  terminationGracePeriodSeconds - optional int (default 30)
  preStopSleepSeconds - optional int (default 10; set to 0 to omit lifecycle)
  extraPorts - optional list of additional containerPort entries (raw). In k8s
               a containerPort is purely informational (it does NOT gate which
               ports are reachable on the pod IP — pod-to-pod traffic on any
               port works regardless), but declaring the cluster gossip port
               documents intent and feeds tooling. Default: omitted.
  extraVolumes - optional list, rendered into spec.template.spec.volumes
  extraVolumeMounts - optional list, rendered into the container's volumeMounts
  initContainers - optional list, rendered into spec.template.spec.initContainers
  extraEnv - optional list, rendered into the container's `env:` (raw EnvVar
             objects). Unlike the configmap-sourced `envFrom`, this carries
             entries a ConfigMap can't express — notably `valueFrom.fieldRef`
             (e.g. POD_IP from status.podIP for shape-2 cluster gossip).
  podSecurityContext - optional dict, rendered into spec.template.spec.securityContext
*/}}
{{- define "websocket-gateway.deployment" -}}
{{- $root := .root -}}
{{- $portName := default "http" .portName -}}
{{- $grace := default 30 .terminationGracePeriodSeconds -}}
{{- $preStop := default 10 .preStopSleepSeconds -}}
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "websocket-gateway.fullname" $root }}-{{ .name }}
  namespace: {{ $root.Release.Namespace }}
  labels:
    {{- include "websocket-gateway.labels" $root | nindent 4 }}
    app.kubernetes.io/component: {{ .component }}
spec:
  replicas: {{ .replicas }}
  selector:
    matchLabels:
      {{- include "websocket-gateway.selectorLabels" $root | nindent 6 }}
      app.kubernetes.io/component: {{ .component }}
  template:
    metadata:
      labels:
        {{- include "websocket-gateway.selectorLabels" $root | nindent 8 }}
        app.kubernetes.io/component: {{ .component }}
    spec:
      terminationGracePeriodSeconds: {{ $grace }}
      {{- with .podSecurityContext }}
      securityContext:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      {{- with .extraVolumes }}
      volumes:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      {{- with .initContainers }}
      initContainers:
        {{- toYaml . | nindent 8 }}
      {{- end }}
      containers:
        - name: {{ .name }}
          image: "{{ .image.repository }}:{{ .image.tag }}"
          imagePullPolicy: {{ .image.pullPolicy }}
          ports:
            - name: {{ $portName }}
              containerPort: {{ .port }}
              protocol: TCP
            {{- with .extraPorts }}
            {{- toYaml . | nindent 12 }}
            {{- end }}
          envFrom:
            - configMapRef:
                name: {{ include "websocket-gateway.fullname" $root }}-{{ .envFromConfigMap }}
          {{- with .extraEnv }}
          env:
            {{- toYaml . | nindent 12 }}
          {{- end }}
          {{- with .extraVolumeMounts }}
          volumeMounts:
            {{- toYaml . | nindent 12 }}
          {{- end }}
          {{- if gt (int $preStop) 0 }}
          lifecycle:
            preStop:
              exec:
                command: ["sh", "-c", "sleep {{ $preStop }}"]
          {{- end }}
          {{- with .probes }}
          livenessProbe:
            httpGet:
              path: {{ .livenessPath }}
              port: {{ $portName }}
            initialDelaySeconds: 15
            periodSeconds: 15
            # EKS finding #3 follow-up: the k8s default (1s) is too twitchy
            # for a CPU-throttled pod — a slow-but-alive event loop must not
            # count as a liveness failure.
            timeoutSeconds: {{ default 3 .livenessTimeoutSeconds }}
            # EKS finding #18: a transient saturation spike (a pod busy for
            # ~10-15s) must NOT trip the cascade by getting SIGTERM-killed. With
            # periodSeconds 15 + timeoutSeconds 3, failureThreshold 5 means a
            # genuinely-dead process still gets killed at ~5×15s ≈ 75s, while a
            # brief spike rides through. The readiness saturation tier (NotReady,
            # not killed) handles the load; liveness only fires for true death.
            failureThreshold: {{ default 5 .livenessFailureThreshold }}
          readinessProbe:
            httpGet:
              path: {{ .readinessPath }}
              port: {{ $portName }}
            initialDelaySeconds: 5
            periodSeconds: 5
          {{- end }}
          resources:
            {{- toYaml .resources | nindent 12 }}
{{- end }}
