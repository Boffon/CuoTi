<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { ArrowRight, CalendarClock, CheckCircle2, Pencil, Plus, Target, Trash2, UserRound, Users } from 'lucide-vue-next'
import AppModal from '../components/AppModal.vue'
import LayoutSwitch from '../components/LayoutSwitch.vue'
import { useGridLayout } from '../composables/useGridLayout'
import { createStudent, deleteStudent, nextLessonDate, setActiveStudent, setLayoutCols, state, ui, updateStudent, visibleStudents } from '../store'
import { toast } from '../composables/toast'
import { GRADES, type LayoutCols, type Student } from '../types'
import { isDue } from '../utils/practice'

const students = computed(() => visibleStudents())
const archived = computed(() => state.students.filter((s) => s.archived))
const showArchived = ref(false)

/** 学员卡片同样跟随全局版式；最小可读宽度 300px，四列只在够宽时才会真的排四列 */
const layoutCols = computed<LayoutCols>({
  get: () => ui.layoutCols,
  set: (value) => void setLayoutCols(value)
})
const { gridEl, cols: gridCols, gridClass, gridStyle } = useGridLayout(layoutCols, { two: 300, four: 236 })

const formOpen = ref(false)
const editing = ref<Student | null>(null)
const saving = ref(false)
const pendingDelete = ref<Student | null>(null)

const form = reactive({
  name: '',
  grade: '九年级',
  school: '',
  subjects: '' as string,
  guardian: '',
  contact: '',
  note: '',
  /** 下次上课日，用来判断「这次课要复查哪些题」 */
  nextLessonAt: ''
})

interface Row {
  student: Student
  total: number
  due: number
  mastered: number
  papers: number
  lastAt: string
}

const rows = computed<Row[]>(() =>
  students.value.map((student) => {
    const questions = state.questions.filter((q) => q.student_id === student.id)
    return {
      student,
      total: questions.length,
      due: questions.filter((q) => isDue(q, nextLessonDate(student.id))).length,
      mastered: questions.filter((q) => q.mastery === 2).length,
      papers: state.papers.filter((p) => p.student_id === student.id).length,
      lastAt: questions.reduce((latest, q) => (q.created_at > latest ? q.created_at : latest), '')
    }
  })
)

const unassigned = computed(() => state.questions.filter((q) => q.student_id == null))

function openCreate() {
  editing.value = null
  form.name = ''
  form.grade = '九年级'
  form.school = ''
  form.subjects = ''
  form.guardian = ''
  form.contact = ''
  form.note = ''
  form.nextLessonAt = ''
  formOpen.value = true
}

function openEdit(student: Student) {
  editing.value = student
  form.name = student.name
  form.grade = student.grade
  form.school = student.school ?? ''
  form.subjects = (student.subjects ?? []).join('、')
  form.guardian = student.guardian ?? ''
  form.contact = student.contact ?? ''
  form.note = student.note ?? ''
  form.nextLessonAt = student.next_lesson_at ?? ''
  formOpen.value = true
}

async function save() {
  if (!form.name.trim()) {
    toast('请填写学员姓名', 'warning')
    return
  }
  saving.value = true
  try {
    const subjects = form.subjects
      .split(/[、,，\s]+/)
      .map((item) => item.trim())
      .filter(Boolean)
    if (editing.value) {
      await updateStudent(editing.value.id, {
        name: form.name.trim(),
        grade: form.grade,
        school: form.school,
        subjects,
        guardian: form.guardian,
        contact: form.contact,
        note: form.note,
        next_lesson_at: form.nextLessonAt.trim() || undefined
      })
      toast('学员信息已更新', 'success')
    } else {
      await createStudent({
        name: form.name,
        grade: form.grade,
        school: form.school,
        subjects,
        guardian: form.guardian,
        contact: form.contact,
        note: form.note,
        next_lesson_at: form.nextLessonAt.trim() || undefined
      })
      toast(`已添加学员「${form.name.trim()}」`, 'success')
    }
    formOpen.value = false
  } finally {
    saving.value = false
  }
}

async function confirmDelete() {
  if (!pendingDelete.value) return
  const name = pendingDelete.value.name
  await deleteStudent(pendingDelete.value.id)
  pendingDelete.value = null
  toast(`已删除学员「${name}」，其错题与练习记录仍保留，标记为未指定学员`, 'success', 4200)
}

async function toggleArchive(student: Student) {
  await updateStudent(student.id, { archived: !student.archived })
}

async function enter(student: Student, view: 'bank' | 'practice') {
  await setActiveStudent(student.id)
  ui.view = view
}

function percent(part: number, total: number): string {
  return total ? `${Math.round((part / total) * 100)}%` : '—'
}
</script>

<template>
  <div class="view">
    <div class="workspace students-page">
      <div class="page-head">
        <div>
          <p>一个学员就是一本错题本。录卷时选学员，之后题库、练习、统计都按学员分开看。</p>
        </div>
        <div class="page-head-actions">
          <LayoutSwitch v-model="layoutCols" :effective="gridCols" />
          <button class="btn btn-primary" @click="openCreate"><Plus :size="14" /> 新增学员</button>
        </div>
      </div>

      <div v-if="!students.length" class="empty">
        <div class="empty-icon"><Users :size="24" /></div>
        <div class="empty-title">还没有学员</div>
        <div class="empty-desc">先建一个学员，再去「录入」导入他/她的作业或试卷。错题会按学员自动归档。</div>
        <button class="btn btn-primary" @click="openCreate"><Plus :size="14" /> 新增学员</button>
      </div>

      <div v-else ref="gridEl" class="student-grid layout-grid" :class="gridClass" :style="gridStyle">
        <div
          v-for="row in rows"
          :key="row.student.id"
          class="student-card"
          :class="{ active: ui.activeStudentId === row.student.id }"
        >
          <div class="student-head">
            <div class="avatar">{{ row.student.name.slice(0, 1) }}</div>
            <div style="flex: 1; min-width: 0">
              <div class="student-name">
                {{ row.student.name }}
                <span v-if="ui.activeStudentId === row.student.id" class="badge badge-indigo">当前</span>
              </div>
              <div class="student-sub">
                {{ row.student.grade }}<template v-if="row.student.school"> · {{ row.student.school }}</template>
              </div>
              <div v-if="row.student.next_lesson_at" class="student-lesson">
                <CalendarClock :size="11" /> 下次课 {{ row.student.next_lesson_at.slice(5) }}
              </div>
            </div>
            <button class="btn btn-ghost btn-icon" title="编辑" @click="openEdit(row.student)"><Pencil :size="13" /></button>
          </div>

          <div v-if="row.student.subjects.length" class="subject-row">
            <span v-for="s in row.student.subjects" :key="s" class="chip" style="height: 20px; font-size: 11px">{{ s }}</span>
          </div>

          <div class="stat-row">
            <div class="stat-cell">
              <div class="stat-num">{{ row.total }}</div>
              <div class="stat-cap">错题</div>
            </div>
            <div class="stat-cell">
              <div class="stat-num due">{{ row.due }}</div>
              <div class="stat-cap">待复查</div>
            </div>
            <div class="stat-cell">
              <div class="stat-num ok">{{ percent(row.mastered, row.total) }}</div>
              <div class="stat-cap">掌握率</div>
            </div>
            <div class="stat-cell">
              <div class="stat-num">{{ row.papers }}</div>
              <div class="stat-cap">试卷</div>
            </div>
          </div>

          <div class="student-actions">
            <button class="btn btn-sm" @click="enter(row.student, 'bank')">错题本 <ArrowRight :size="12" /></button>
            <button class="btn btn-sm" @click="enter(row.student, 'practice')"><Target :size="12" /> 练习</button>
            <button class="btn btn-ghost btn-icon" title="归档 / 取消归档" @click="toggleArchive(row.student)">
              <CalendarClock :size="13" />
            </button>
            <button class="btn btn-ghost btn-icon" title="删除学员" @click="pendingDelete = row.student"><Trash2 :size="13" /></button>
          </div>
        </div>
      </div>

      <div v-if="unassigned.length" class="hint unassigned">
        <CheckCircle2 :size="13" />
        还有 {{ unassigned.length }} 道错题没有归属学员。可到「题库」筛选后批量调整，或忽略（不影响练习与导出）。
      </div>

      <div v-if="archived.length" class="archived-block">
        <button class="btn btn-ghost btn-sm" @click="showArchived = !showArchived">
          {{ showArchived ? '收起' : '查看' }}已归档学员（{{ archived.length }}）
        </button>
        <div v-if="showArchived" class="archived-list">
          <div v-for="student in archived" :key="student.id" class="archived-row">
            <span>{{ student.name }} · {{ student.grade }}</span>
            <button class="btn btn-sm" @click="toggleArchive(student)">取消归档</button>
          </div>
        </div>
      </div>
    </div>

    <AppModal v-if="formOpen" :title="editing ? '编辑学员' : '新增学员'" @close="formOpen = false">
      <template #description>年级会作为录卷时的默认值；常用学科可减少重复填写。</template>
      <div class="row-2">
        <div class="field">
          <label class="label">姓名<span class="req">*</span></label>
          <input v-model="form.name" class="input" placeholder="例如：王小明" />
        </div>
        <div class="field">
          <label class="label">年级</label>
          <select v-model="form.grade" class="select">
            <option v-for="g in GRADES" :key="g" :value="g">{{ g }}</option>
          </select>
        </div>
      </div>
      <div class="row-2">
        <div class="field">
          <label class="label">学校</label>
          <input v-model="form.school" class="input" placeholder="可空" />
        </div>
        <div class="field">
          <label class="label">常用学科</label>
          <input v-model="form.subjects" class="input" placeholder="物理、数学（顿号或逗号分隔）" />
        </div>
      </div>
      <div class="row-2">
        <div class="field">
          <label class="label">家长称呼</label>
          <input v-model="form.guardian" class="input" placeholder="例如：王女士" />
        </div>
        <div class="field">
          <label class="label">联系方式</label>
          <input v-model="form.contact" class="input" placeholder="手机 / 微信，可空" />
        </div>
      </div>
      <div class="field">
        <label class="label">下次上课日</label>
        <input v-model="form.nextLessonAt" type="date" class="input" />
        <div class="hint" style="margin-top: 4px">
          用来判断「这次课要复查哪些题」。留空则按最近一次练习 + 上课周期自动推算。
        </div>
      </div>
      <div class="field">
        <label class="label">备注</label>
        <input v-model="form.note" class="input" placeholder="例如：初三冲刺，重点补力学" />
      </div>
      <template #actions>
        <button class="btn" @click="formOpen = false">取消</button>
        <button class="btn btn-primary" :disabled="saving" @click="save">保存</button>
      </template>
    </AppModal>

    <AppModal v-if="pendingDelete" title="删除这个学员？" @close="pendingDelete = null">
      <template #description>学员会被移除，但错题、试卷与练习记录都保留下来。</template>
      <div class="hint">
        「{{ pendingDelete?.name }}」名下的
        {{ state.questions.filter((q) => q.student_id === pendingDelete?.id).length }} 道错题会变成「未指定学员」，仍可检索、练习、导出。
      </div>
      <template #actions>
        <button class="btn" @click="pendingDelete = null">取消</button>
        <button class="btn btn-danger" @click="confirmDelete"><Trash2 :size="14" /> 删除学员</button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped>
.students-page {
  overflow: auto;
  /* 同错题本：固定滚动条占位，列数切换时宽度不跳 */
  scrollbar-gutter: stable;
}
.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}
.page-head p {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-3);
  line-height: 1.7;
  max-width: 620px;
}
.page-head-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.student-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 12px;
}
/* 单列时学员卡够宽（≥760px），就转成「学员 | 统计 | 操作」三栏，
   一张卡横跨整屏才不会显得空荡；容器不够宽则维持原来的竖排。 */
.layout-grid.cols-1 {
  container-type: inline-size;
  container-name: student-cols-1;
}
@container student-cols-1 (min-width: 760px) {
  .student-card {
    display: grid;
    grid-template-columns: 220px minmax(240px, 1fr) auto;
    grid-template-areas:
      'head stats actions'
      'subj stats actions';
    column-gap: 22px;
    row-gap: 8px;
    align-items: center;
    padding: 14px 18px;
  }
  .student-head {
    grid-area: head;
  }
  .subject-row {
    grid-area: subj;
    margin-top: 0;
  }
  .stat-row {
    grid-area: stats;
    margin: 0;
    padding: 0;
    border-top: 0;
    border-bottom: 0;
    border-left: 1px solid #f2f4f9;
    border-right: 1px solid #f2f4f9;
  }
  .student-actions {
    grid-area: actions;
    flex-wrap: nowrap;
  }
  .student-actions .btn-icon {
    margin-left: 0;
  }
}
/* 四列紧凑档：内边距与统计数字降一档，仍保证四个统计格不换行 */
.layout-grid.cols-4 .student-card {
  padding: 11px 12px;
}
.layout-grid.cols-4 .stat-num {
  font-size: 13.5px;
}
.layout-grid.cols-4 .stat-row {
  margin: 10px 0 8px;
  padding: 8px 0;
}
.layout-grid.cols-4 .student-actions {
  flex-wrap: wrap;
}
.student-lesson {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
}
.student-card {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 14px;
  transition: all 0.15s;
}
.student-card:hover {
  border-color: #c9d0ea;
  box-shadow: 0 6px 20px rgba(30, 41, 90, 0.07);
}
.student-card.active {
  border-color: #b9bdf0;
  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.08);
}
.student-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.avatar {
  width: 38px;
  height: 38px;
  border-radius: 12px;
  background: linear-gradient(135deg, #eef0ff, #e6f0ff);
  color: #4f46e5;
  font-weight: 700;
  font-size: 16px;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.student-name {
  font-size: 14px;
  font-weight: 650;
  display: flex;
  align-items: center;
  gap: 6px;
}
.student-sub {
  font-size: 11.5px;
  color: var(--text-3);
  margin-top: 2px;
}
.subject-row {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 10px;
}
.stat-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 4px;
  margin: 12px 0 10px;
  padding: 10px 0;
  border-top: 1px solid #f2f4f9;
  border-bottom: 1px solid #f2f4f9;
}
.stat-cell {
  text-align: center;
}
.stat-num {
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.2px;
}
.stat-num.due {
  color: #c02b31;
}
.stat-num.ok {
  color: #0f7d52;
}
.stat-cap {
  font-size: 10.5px;
  color: var(--text-3);
  margin-top: 1px;
}
.student-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}
.student-actions .btn-icon {
  margin-left: auto;
}
.student-actions .btn-icon + .btn-icon {
  margin-left: 0;
}
.unassigned {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 16px;
  padding: 10px 12px;
  background: #fffbf0;
  border: 1px solid #f6e6c8;
  border-radius: 8px;
  color: #8a6212;
}
.archived-block {
  margin-top: 14px;
}
.archived-list {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.archived-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 12.5px;
  background: #fafbfe;
}
</style>
