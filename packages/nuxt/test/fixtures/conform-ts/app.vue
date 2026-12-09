<script setup lang="ts">
const webmcp = useWebMcp();
</script>

<template>
  <main>
    <p data-testid="webmcp-phase">{{ webmcp.phase.value }}</p>
    <p data-testid="webmcp-message">{{ webmcp.message.value ?? "" }}</p>
    <p data-testid="webmcp-activities">{{ webmcp.activities.value.length }}</p>
  </main>
</template>
