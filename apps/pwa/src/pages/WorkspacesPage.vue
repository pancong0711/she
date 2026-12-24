<script setup lang="ts">
import WorkspaceAuthorizationPanel from '../components/WorkspaceAuthorizationPanel.vue'
import SharedTopologyGraph from '../components/SharedTopologyGraph.vue'
import SharedWorkspacePanel from '../components/SharedWorkspacePanel.vue'
</script>

<template>
  <section class="workspaces-page">
    <WorkspaceAuthorizationPanel />
    <SharedTopologyGraph />
    <SharedWorkspacePanel />
  </section>
</template>

<style scoped>
.workspaces-page { display: grid; gap: 16px; }
</style>
