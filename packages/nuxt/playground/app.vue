<script setup lang="ts" vapor>
import { counterChanged, counterIncrement, counterRead } from "#acid-cat";

const counter = useCapability(counterRead);
const increment = useCapability(counterIncrement);
const changes = useEvent(counterChanged);
const webmcp = useWebMcp();

const onIncrement = async () => {
  await increment.execute({ by: 1 });
  await counter.execute();
};
</script>

<template>
  <main>
    <p data-testid="read-status">{{ counter.status.value }}</p>
    <p data-testid="read-count">{{ counter.value.value?.count ?? 0 }}</p>
    <p data-testid="read-cookie">{{ counter.value.value?.cookie ?? "" }}</p>
    <p data-testid="increment-status">{{ increment.status.value }}</p>
    <p data-testid="event-status">{{ changes.status.value }}</p>
    <p data-testid="webmcp-phase">{{ webmcp.phase.value }}</p>
    <p class="latest-event">{{ changes.latest.value?.data.count ?? "none" }}</p>
    <button type="button" @click="onIncrement">Increment</button>
  </main>
</template>
