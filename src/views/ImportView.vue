<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import { ClipboardPaste, FileText, Loader2, Pencil, Plus, Scissors, Trash2, UploadCloud, UserRound, Wand2 } from 'lucide-vue-next'
import { disposePaperSource, isDocxFile, openDocumentFile, type OpenedDocument } from '../utils/source'
import { createPaper, createStudent, deletePaper, state, syncStudentOfPaper, ui, updatePaper } from '../store'
import { toast } from '../composables/toast'
import AppModal from '../components/AppModal.vue'
import GradeSelect from '../components/GradeSelect.vue'
import QuickShotDialog from '../components/QuickShotDialog.vue'
import { subjectName } from '../utils/label'
import { PAPER_KINDS, paperKindLabel, type Paper, type PaperKind } from '../types'
import { todayKey } from '../utils/practice'

const fileInput = ref<HTMLInputElement>()
const opened = shallowRef<OpenedDocument | null>(null)
const selectedFile = ref<File | null>(null)
const parsing = ref(false)
const importing = ref(false)
const dragging = ref(false)
const pendingDelete = ref<number | null>(null)
const editingPaper = ref<Paper | null>(null)
const savingEdit = ref(false)
const subjectTouched = ref(false)
const editSubjectTouched = ref(false)
const quickOpen = ref(false)
const studentModal = ref(false)
const titleTouched = ref(false)

const students = computed(() => state.students.filter((s) => !s.archived))

const form = reactive({
  studentId: ui.activeStudentId as number | null,
  title: '',
  subject: '',
  grade: '',
  kind: 'homework' as PaperKind,
  exam_date: todayKey(),
  score: '' as string | number,
  full_score: '' as string | number
})

const editForm = reactive({
  studentId: null as number | null,
  title: '',
  subject: '',
  grade: '',
  kind: 'homework' as PaperKind,
  exam_date: todayKey(),
  score: '' as string | number,
  full_score: '' as string | number,
  note: ''
})

const newStudent = reactive({ name: '', grade: '九年级上', school: '' })

/** 截图速存题：未关联任何试卷 */
const quickCount = computed(() => state.questions.filter((q) => q.paper_id == null).length)
const subjectMissing = computed(() => !form.subject.trim())
const editSubjectMissing = computed(() => !editForm.subject.trim())
const canImport = computed(
  () => !!opened.value && form.title.trim().length > 0 && !subjectMissing.value && !parsing.value && !importing.value
)

/** 学员默认学科，选中学员后自动带出，减少重复填写 */
const studentSubjects = computed(() => {
  const student = state.students.find((s) => s.id === form.studentId)
  return student?.subjects ?? []
})

const kindLabel = computed(() => PAPER_KINDS.find((k) => k.key === form.kind)?.label ?? '')

/** 未手动改标题时，按「学员 + 学科 + 类型 + 日期」自动拼一个 */
function suggestTitle(): string {
  const student = state.students.find((s) => s.id === form.studentId)
  return [student?.name, form.subject, kindLabel.value, form.exam_date].filter(Boolean).join(' ')
}

watch(
  () => [form.studentId, form.subject, form.kind, form.exam_date] as const,
  () => {
    if (!titleTouched.value) form.title = suggestTitle()
  }
)

watch(
  () => form.studentId,
  (id) => {
    const student = state.students.find((s) => s.id === id)
    if (!student) return
    if (!form.grade) form.grade = student.grade
    if (!form.subject && student.subjects.length === 1) form.subject = student.subjects[0]
  }
)

const fileSizeText = computed(() => {
  if (!selectedFile.value) return ''
  const mb = selectedFile.value.size / 1024 / 1024
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(selectedFile.value.size / 1024)} KB`
})

function questionCount(paperId: number): number {
  return state.questions.filter((q) => q.paper_id === paperId).length
}

async function handleFile(file: File | undefined | null) {
  if (!file) return
  const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf'
  if (!isPdf && !isDocxFile(file)) {
    toast('仅支持 PDF 或 Word（.docx）格式的试卷文件', 'error')
    return
  }
  if (file.size > 120 * 1024 * 1024) {
    toast('文件超过 120 MB，请压缩后再导入', 'error')
    return
  }
  parsing.value = true
  selectedFile.value = file
  opened.value = null
  try {
    const result = await openDocumentFile(file)
    opened.value = result
    form.title = suggestTitle() || file.name.replace(/\.(pdf|docx)$/i, '').replace(/[_-]+/g, ' ').trim() || '未命名试卷'
    titleTouched.value = false
    toast(`已解析 ${result.pageCount} 页${result.kind === 'docx' ? ' Word' : ' PDF'}，请确认试卷信息`, 'success')
  } catch (error) {
    const message = (error as Error).message || ''
    selectedFile.value = null
    if (fileInput.value) fileInput.value.value = ''
    if (isPdf && /password/i.test(message)) toast('该 PDF 已加密，暂不支持导入加密文档', 'error')
    else toast('解析失败：文件可能已损坏或格式不支持', 'error')
  } finally {
    parsing.value = false
  }
}

function onDrop(event: DragEvent) {
  dragging.value = false
  handleFile(event.dataTransfer?.files?.[0])
}

async function doImport() {
  if (!opened.value) return
  if (subjectMissing.value) {
    subjectTouched.value = true
    toast('请填写学科，题目编号会以「学科 + 序号」展示', 'warning')
    return
  }
  importing.value = true
  try {
    const student = state.students.find((s) => s.id === form.studentId)
    const paper = await createPaper({
      title: form.title.trim(),
      subject: form.subject.trim(),
      grade: form.grade.trim() || student?.grade || '',
      page_count: opened.value.pageCount,
      student_id: form.studentId,
      student_name: student?.name ?? '',
      kind: form.kind,
      exam_date: form.exam_date,
      score: form.score === '' ? undefined : Number(form.score),
      full_score: form.full_score === '' ? undefined : Number(form.full_score),
      source_name: selectedFile.value?.name,
      source_type: opened.value.kind,
      file: opened.value.bytes
    })
    opened.value.cache(paper.id)
    ui.activePaperId = paper.id
    ui.view = 'cut'
    toast(`「${paper.title}」导入成功，共 ${paper.page_count} 页，开始切割题目`, 'success')
    opened.value = null
    selectedFile.value = null
    form.title = ''
    titleTouched.value = false
    subjectTouched.value = false
    if (fileInput.value) fileInput.value.value = ''
  } catch (error) {
    toast('导入失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    importing.value = false
  }
}

async function addStudent() {
  if (!newStudent.name.trim()) {
    toast('请填写学员姓名', 'warning')
    return
  }
  const student = await createStudent({
    name: newStudent.name,
    grade: newStudent.grade || '九年级上',
    school: newStudent.school
  })
  form.studentId = student.id
  form.grade = student.grade
  studentModal.value = false
  newStudent.name = ''
  newStudent.school = ''
  toast(`已添加学员「${student.name}」`, 'success')
}

function continueCut(paperId: number) {
  ui.activePaperId = paperId
  ui.view = 'cut'
}

function openEdit(paper: Paper) {
  editingPaper.value = paper
  editSubjectTouched.value = false
  editForm.studentId = paper.student_id
  editForm.title = paper.title
  editForm.subject = paper.subject
  editForm.grade = paper.grade
  editForm.kind = paper.kind
  editForm.exam_date = paper.exam_date
  editForm.score = paper.score ?? ''
  editForm.full_score = paper.full_score ?? ''
  editForm.note = paper.note ?? ''
}

async function saveEdit() {
  const target = editingPaper.value
  if (!target) return
  const title = editForm.title.trim()
  if (!title) {
    toast('试卷标题不能为空', 'warning')
    return
  }
  if (editSubjectMissing.value) {
    editSubjectTouched.value = true
    toast('请填写学科，题目编号会以「学科 + 序号」展示', 'warning')
    return
  }
  savingEdit.value = true
  try {
    const student = state.students.find((s) => s.id === editForm.studentId)
    await updatePaper(target.id, {
      title,
      subject: editForm.subject.trim(),
      grade: editForm.grade.trim(),
      kind: editForm.kind,
      exam_date: editForm.exam_date,
      score: editForm.score === '' ? undefined : Number(editForm.score),
      full_score: editForm.full_score === '' ? undefined : Number(editForm.full_score),
      note: editForm.note,
      student_id: editForm.studentId,
      student_name: student?.name ?? target.student_name
    })
    toast('试卷信息已更新，题目快照已同步', 'success')
    // 改的是当前正在看的那份卷：学员变了，侧栏与错题本口径要跟着变
    if (target.id === ui.activePaperId) await syncStudentOfPaper(target.id)
    editingPaper.value = null
  } catch (error) {
    toast('保存失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    savingEdit.value = false
  }
}

async function confirmDelete() {
  if (pendingDelete.value == null) return
  const id = pendingDelete.value
  const kept = await deletePaper(id)
  await disposePaperSource(id)
  pendingDelete.value = null
  toast(kept ? `试卷已删除，${kept} 道错题保留在题库中` : '试卷已删除', 'success', 3600)
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function scoreText(paper: Paper): string {
  if (paper.score == null) return ''
  return paper.full_score ? `${paper.score}/${paper.full_score} 分` : `${paper.score} 分`
}
</script>

<template>
  <div class="view">
    <div class="workspace" style="max-width: 1080px; margin: 0 auto; width: 100%">
      <div class="hero">
        <div>
          <h1>录入一份作业 / 试卷</h1>
          <p>先选学员，再导入 PDF 或 Word。切割出的错题会带上学员、学科、类型、日期一起入库——之后就算删掉这份卷子，错题也还在。</p>
        </div>
        <div class="hero-badges">
          <span class="chip"><UserRound :size="12" /> 一对一带学员</span>
          <span class="chip"><Wand2 :size="12" /> 错题自动入本</span>
          <span class="chip"><Scissors :size="12" /> 跨页合并</span>
        </div>
      </div>

      <div class="import-grid">
        <div>
          <div
            class="dropzone"
            :class="{ dragging, filled: !!selectedFile }"
            @click="fileInput?.click()"
            @dragover.prevent="dragging = true"
            @dragleave.prevent="dragging = false"
            @drop.prevent="onDrop"
          >
            <input ref="fileInput" type="file" accept="application/pdf,.pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx" hidden @change="handleFile(($event.target as HTMLInputElement).files?.[0])" />
            <template v-if="!selectedFile">
              <div class="drop-icon"><UploadCloud :size="26" /></div>
              <div class="drop-title">拖拽 PDF / Word 到此处，或点击选择文件</div>
              <div class="hint">支持多页 PDF 与 .docx 试卷（十几页也可），最大 120 MB · 文件仅保存在本机</div>
            </template>
            <template v-else>
              <div class="drop-icon" :style="{ background: parsing ? '#eef0ff' : '#e7f7f1', color: parsing ? '#4f46e5' : '#059669' }">
                <Loader2 v-if="parsing" :size="24" class="spin" />
                <FileText v-else :size="24" />
              </div>
              <div class="drop-title drop-title-file" :title="selectedFile.name">{{ selectedFile.name }}</div>
              <div class="hint">
                <template v-if="parsing">正在解析页面…</template>
                <template v-else-if="opened">{{ fileSizeText }} · {{ opened.pageCount }} 页 · 解析完成，点击可更换文件</template>
                <template v-else>解析失败，点击重新选择</template>
              </div>
            </template>
          </div>

          <div class="card card-pad" style="margin-top: 16px">
            <div class="section-title">学员与试卷信息</div>

            <div class="field">
              <label class="label">学员<span class="req">*</span></label>
              <div class="student-row">
                <select v-model.number="form.studentId" class="select" style="flex: 1">
                  <option :value="null">未指定学员（临时录入）</option>
                  <option v-for="s in students" :key="s.id" :value="s.id">{{ s.name }} · {{ s.grade }}</option>
                </select>
                <button class="btn btn-sm" @click="studentModal = true"><Plus :size="13" /> 新学员</button>
              </div>
              <div v-if="!students.length" class="hint" style="margin-top: 4px">
                还没有学员。建议先在「学员」页建好，再回来录卷；也可以先点「新学员」快速添加。
              </div>
            </div>

            <div class="row-3">
              <div class="field">
                <label class="label">类型</label>
                <select v-model="form.kind" class="select">
                  <option v-for="k in PAPER_KINDS" :key="k.key" :value="k.key">{{ k.label }}</option>
                </select>
              </div>
              <div class="field">
                <label class="label">日期</label>
                <input v-model="form.exam_date" type="date" class="input" />
              </div>
              <div class="field">
                <label class="label">学科<span class="req">*</span></label>
                <input
                  v-model="form.subject"
                  class="input"
                  :class="{ invalid: subjectMissing && subjectTouched }"
                  placeholder="例如：物理"
                  @blur="subjectTouched = true"
                />
                <div v-if="subjectMissing && subjectTouched" class="field-error">请填写学科，用于生成「物理1」这样的题目编号</div>
              </div>
            </div>

            <div v-if="studentSubjects.length" class="subject-chips">
              <span class="hint" style="font-size: 11.5px">常用：</span>
              <button v-for="s in studentSubjects" :key="s" class="chip chip-btn" @click="form.subject = s">{{ s }}</button>
            </div>

            <div class="row-3">
              <div class="field">
                <label class="label">年级</label>
                <GradeSelect v-model="form.grade" class="select" allow-empty empty-label="未设置年级" />
              </div>
              <div class="field">
                <label class="label">得分</label>
                <input v-model="form.score" type="number" class="input" placeholder="可空" />
              </div>
              <div class="field">
                <label class="label">满分</label>
                <input v-model="form.full_score" type="number" class="input" placeholder="可空" />
              </div>
            </div>

            <div class="field">
              <label class="label">试卷标题<span class="req">*</span></label>
              <input v-model="form.title" class="input" placeholder="例如：王小明 物理 月考 2026-11-15" @input="titleTouched = true" />
              <div class="hint" style="margin-top: 4px">默认按「学员 + 学科 + 类型 + 日期」自动生成，可手动改</div>
            </div>

            <button class="btn btn-primary btn-lg" style="width: 100%; margin-top: 6px" :disabled="!canImport" @click="doImport">
              <Loader2 v-if="importing" :size="16" class="spin" />
              <Scissors v-else :size="16" />
              {{ importing ? '正在导入…' : '导入并开始切割' }}
            </button>
            <div class="hint" style="margin-top: 10px; text-align: center">导入后可随时回到「题目切割」继续处理同一份试卷</div>
          </div>
        </div>

        <div class="side-col">
          <div class="card card-pad">
            <div class="section-title">
              截图速存 <span class="count">{{ quickCount }}</span>
            </div>
            <div class="hint" style="line-height: 1.7; margin-bottom: 10px">
              题目截图直接入库，不调用 AI、不识别文字。适合零散错题：拍照或截图即可，答案也可单独贴。
            </div>
            <button class="btn btn-primary" style="width: 100%" @click="quickOpen = true">
              <ClipboardPaste :size="14" /> 粘贴截图入库
            </button>
          </div>

          <div class="card card-pad">
            <div class="section-title">
              已录入试卷 <span class="count">{{ state.papers.length }}</span>
            </div>
            <div v-if="state.papers.length === 0" class="hint" style="padding: 24px 0; text-align: center">
              还没有录入过试卷。<br />导入第一份 PDF 或 Word 后，它会出现在这里。
            </div>
            <div v-else class="paper-list">
              <div v-for="paper in state.papers" :key="paper.id" class="paper-row">
                <div class="paper-icon"><FileText :size="17" /></div>
                <div style="flex: 1; min-width: 0">
                  <div class="paper-title" :title="paper.title">{{ paper.title }}</div>
                  <div class="paper-meta">
                    {{ paper.student_name || '未指定学员' }} · {{ subjectName(paper.subject) }} · {{ paperKindLabel(paper.kind) }} · {{ paper.exam_date }} ·
                    {{ questionCount(paper.id) }} 题
                    <template v-if="scoreText(paper)"> · {{ scoreText(paper) }}</template>
                  </div>
                </div>
                <div class="paper-actions">
                  <button class="btn btn-ghost btn-icon" title="编辑试卷信息" @click="openEdit(paper)">
                    <Pencil :size="14" />
                  </button>
                  <button class="btn btn-sm" @click="continueCut(paper.id)"><Scissors :size="13" /> 切割</button>
                  <button class="btn btn-ghost btn-icon" title="删除试卷" @click="pendingDelete = paper.id">
                    <Trash2 :size="14" />
                  </button>
                </div>
              </div>
            </div>
            <div class="hint" style="margin-top: 14px; border-top: 1px solid var(--border); padding-top: 12px">
              删除试卷只移除这份卷子和原始文件，已切出的错题会保留，并标记为「独立错题」。
            </div>
          </div>
        </div>
      </div>
    </div>

    <QuickShotDialog v-if="quickOpen" @close="quickOpen = false" />

    <AppModal v-if="studentModal" title="添加学员" @close="studentModal = false">
      <template #description>一对一场景下的学员档案，后续录卷、练习、统计都按学员归档。</template>
      <div class="field">
        <label class="label">姓名<span class="req">*</span></label>
        <input v-model="newStudent.name" class="input" placeholder="例如：王小明" />
      </div>
      <div class="row-2">
        <div class="field">
          <label class="label">年级</label>
          <GradeSelect v-model="newStudent.grade" class="select" />
        </div>
        <div class="field">
          <label class="label">学校</label>
          <input v-model="newStudent.school" class="input" placeholder="可空" />
        </div>
      </div>
      <template #actions>
        <button class="btn" @click="studentModal = false">取消</button>
        <button class="btn btn-primary" @click="addStudent"><Plus :size="14" /> 添加</button>
      </template>
    </AppModal>

    <AppModal v-if="pendingDelete != null" title="删除这份试卷？" @close="pendingDelete = null">
      <template #description>试卷会被移除，但由它切出的错题会保留。</template>
      <div class="hint" style="line-height: 1.8">
        即将删除：<strong>{{ state.papers.find((p) => p.id === pendingDelete)?.title }}</strong>
        （{{ pendingDelete ? questionCount(pendingDelete) : 0 }} 道错题将保留在题库，标记为「独立错题」）<br />
        删除后仍可正常检索、练习、导出这些错题。
      </div>
      <template #actions>
        <button class="btn" @click="pendingDelete = null">取消</button>
        <button class="btn btn-danger" @click="confirmDelete"><Trash2 :size="14" /> 删除试卷</button>
      </template>
    </AppModal>

    <AppModal v-if="editingPaper" title="编辑试卷信息" @close="editingPaper = null">
      <template #description>修改会同步到由这份卷切出的错题（题目本身不动）。</template>
      <div class="field">
        <label class="label">试卷标题<span class="req">*</span></label>
        <input v-model="editForm.title" class="input" placeholder="试卷标题" />
      </div>
      <div class="row-2">
        <div class="field">
          <label class="label">学员</label>
          <select v-model.number="editForm.studentId" class="select">
            <option :value="null">未指定</option>
            <option v-for="s in students" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
        </div>
        <div class="field">
          <label class="label">类型</label>
          <select v-model="editForm.kind" class="select">
            <option v-for="k in PAPER_KINDS" :key="k.key" :value="k.key">{{ k.label }}</option>
          </select>
        </div>
      </div>
      <div class="row-3">
        <div class="field">
          <label class="label">日期</label>
          <input v-model="editForm.exam_date" type="date" class="input" />
        </div>
        <div class="field">
          <label class="label">学科<span class="req">*</span></label>
          <input
            v-model="editForm.subject"
            class="input"
            :class="{ invalid: editSubjectMissing && editSubjectTouched }"
            placeholder="例如：数学"
            @blur="editSubjectTouched = true"
          />
        </div>
        <div class="field">
          <label class="label">年级</label>
          <GradeSelect v-model="editForm.grade" class="select" allow-empty empty-label="未设置年级" />
        </div>
      </div>
      <div class="row-2">
        <div class="field">
          <label class="label">得分</label>
          <input v-model="editForm.score" type="number" class="input" placeholder="可空" />
        </div>
        <div class="field">
          <label class="label">满分</label>
          <input v-model="editForm.full_score" type="number" class="input" placeholder="可空" />
        </div>
      </div>
      <template #actions>
        <button class="btn" @click="editingPaper = null">取消</button>
        <button class="btn btn-primary" :disabled="savingEdit" @click="saveEdit">
          <Loader2 v-if="savingEdit" :size="14" class="spin" />
          保存修改
        </button>
      </template>
    </AppModal>
  </div>
</template>

<style scoped>
.hero {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 18px;
  margin-bottom: 18px;
  padding: 4px 2px;
  flex-wrap: wrap;
}
.hero h1 {
  font-size: 23px;
  margin: 0 0 7px;
  letter-spacing: -0.3px;
}
.hero p {
  margin: 0;
  color: var(--text-2);
  font-size: 13.5px;
  line-height: 1.7;
  max-width: 620px;
}
.hero-badges {
  display: flex;
  gap: 6px;
}
.import-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.import-grid > * {
  min-width: 0;
}
.side-col {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.dropzone {
  border: 1.5px dashed #c7cee0;
  border-radius: var(--radius-lg);
  background: #fff;
  padding: 34px 20px;
  text-align: center;
  cursor: pointer;
  transition: all 0.16s;
}
.dropzone:hover,
.dropzone.dragging {
  border-color: var(--accent);
  background: #f8f8ff;
}
.dropzone.filled {
  border-style: solid;
  border-color: #d6dbea;
}
.drop-icon {
  width: 52px;
  height: 52px;
  border-radius: 14px;
  background: #f1f3fa;
  color: #6b7280;
  display: grid;
  place-items: center;
  margin: 0 auto 12px;
  transition: all 0.2s;
}
.drop-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 6px;
  word-break: break-all;
}
.drop-title-file {
  max-width: 100%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  word-break: normal;
}
.spin {
  animation: spin 0.8s linear infinite;
}
.input.invalid {
  border-color: #f0a3a3;
  background: #fff8f8;
}
.field-error {
  margin-top: 4px;
  font-size: 11.5px;
  color: #dc2626;
}
.student-row {
  display: flex;
  gap: 8px;
  align-items: center;
}
.subject-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: -4px 0 10px;
  flex-wrap: wrap;
}
.chip-btn {
  cursor: pointer;
  border: 1px solid var(--border);
  background: #fff;
}
.chip-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}
.paper-list {
  display: flex;
  flex-direction: column;
  margin: 0 -18px;
  min-width: 0;
}
.paper-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 18px;
  border-bottom: 1px solid #f0f2f7;
  min-width: 0;
}
.paper-row:last-child {
  border-bottom: 0;
}
.paper-row:hover {
  background: #fafbfe;
}
.paper-icon {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: #eef0ff;
  color: #4f46e5;
  display: grid;
  place-items: center;
  flex-shrink: 0;
}
.paper-title {
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.paper-meta {
  font-size: 11.5px;
  color: var(--text-3);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.paper-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  opacity: 0.75;
  transition: opacity 0.15s;
}
.paper-row:hover .paper-actions {
  opacity: 1;
}
@media (max-width: 900px) {
  .import-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
