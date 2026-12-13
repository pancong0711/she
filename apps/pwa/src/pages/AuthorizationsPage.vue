<script setup lang="ts">
import { ref } from 'vue'
import ApprovalGrantsPage from './ApprovalGrantsPage.vue'
import TaskExecutionGrantsPage from './TaskExecutionGrantsPage.vue'
import WorkerGrantsPage from './WorkerGrantsPage.vue'

type AuthorizationTab = 'approval' | 'execution' | 'worker'
const tab = ref<AuthorizationTab>('approval')
</script>

<template>
  <section class="authorizations-page">
    <article class="card">
      <div class="section-head">
        <div>
          <h2>授权中心 / Authorizations</h2>
          <p class="muted">
            按授权意图组合三类长期授权：工具代批、任务推进、共享执行池。Team 卡负责团队作用域摘要，本页负责跨团队管理。
          </p>
        </div>
        <div class="job-actions">
          <button :class="tab === 'approval' ? 'primary' : 'secondary'" @click="tab = 'approval'">工具代批</button>
          <button :class="tab === 'execution' ? 'primary' : 'secondary'" @click="tab = 'execution'">任务推进</button>
          <button :class="tab === 'worker' ? 'primary' : 'secondary'" @click="tab = 'worker'">共享执行池</button>
        </div>
      </div>
    </article>
    <ApprovalGrantsPage v-if="tab === 'approval'" />
    <TaskExecutionGrantsPage v-else-if="tab === 'execution'" />
    <WorkerGrantsPage v-else />
  </section>
</template>

<style scoped>
.authorizations-page { display: grid; gap: 16px; }
</style>
