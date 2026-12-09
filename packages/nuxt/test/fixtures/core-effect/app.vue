<script setup lang="ts" vapor>
import { counterChanged, counterIncrement, counterRead } from "#acid-cat";

const read = useCapability(counterRead);
const increment = useCapability(counterIncrement);
const changes = useEvent(counterChanged);
const effectSession = useEffectSession();
</script>

<template>
  <main>
    <p data-testid="read-status">{{ read.status.value }}</p>
    <p data-testid="read-count">{{ read.value.value?.count ?? 0 }}</p>
    <p data-testid="read-cookie">{{ read.value.value?.cookie ?? "" }}</p>
    <p data-testid="increment-status">{{ increment.status.value }}</p>
    <p data-testid="event-status">{{ changes.status.value }}</p>
    <p data-testid="session-target">{{ effectSession.session.target }}</p>
  </main>
</template>
