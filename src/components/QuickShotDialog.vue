<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ClipboardPaste, ImagePlus, Loader2, Sparkles, Trash2 } from 'lucide-vue-next'
import AppModal from './AppModal.vue'
import SubjectInput from './SubjectInput.vue'
import { createQuestion, setActiveStudent, state, ui } from '../store'
import { compressImage, loadImage } from '../utils/image'
import { toast } from '../composables/toast'
import { DEFAULT_ERROR_TAGS, DIFFICULTY_LABELS, QUESTION_TYPES } from '../types'

const emit = defineEmits<{ close: []; done: [count: number] }>()

interface ShotItem {
  id: number
  image: string
  name: string
  width: number
  height: number
  /** 这一张图自己的科目；批次科目只是默认值，可逐张覆盖 */
  subject: string
}

const items = ref<ShotItem[]>([])
const loading = ref(false)
const busy = ref(false)
const dragging = ref(false)
const pasteTip = ref('')
const savedCount = ref(0)
const fileInput = ref<HTMLInputElement>()
const answerInput = ref<HTMLInputElement>()

/** 可选的答案截图：图片题直接按原图展示答案，不必先跑识别 */
const answerImage = ref('')
const answerBusy = ref(false)
const answerFocused = ref(false)
const answerDragging = ref(false)

const meta = reactive({
  student_id: ui.activeStudentId as number | null,
  subject: '',
  question_type: '其他',
  difficulty: 3,
  knowledge: '',
  error_tags: [] as string[]
})

/** 已用过的学科（学员报读科目 + 已有题目/试卷的学科），作为输入建议 */
const subjectCandidates = computed(() => {
  const used = [
    ...state.students.flatMap((s) => s.subjects ?? []),
    ...state.papers.map((p) => p.subject),
    ...state.questions.map((q) => q.source?.subject ?? '')
  ]
  return Array.from(new Set(used.map((item) => item.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'zh-CN'))
})

/** 默认科目：当前学员只报了一门课时直接带出，否则留空（记为「未设学科」） */
function suggestedSubject(): string {
  const student = state.students.find((s) => s.id === meta.student_id)
  if (student && student.subjects?.length === 1) return student.subjects[0]
  return ''
}

meta.subject = suggestedSubject()

// 换学员时只在该学员「只有一门学科」且当前科目还空着时自动补，避免覆盖已手填的值
watch(
  () => meta.student_id,
  () => {
    if (meta.subject.trim()) return
    meta.subject = suggestedSubject()
  }
)

/** 把批次科目套到全部截图（逐张仍可再改） */
function applySubjectToAll() {
  if (!items.value.length) return
  const value = meta.subject.trim()
  items.value = items.value.map((item) => ({ ...item, subject: value }))
  toast(value ? `已把 ${items.value.length} 张截图的科目设为「${value}」` : `已清空 ${items.value.length} 张截图的科目`, 'info', 2400)
}

/** 错因多选：点一下加/去一标签 */
function toggleTag(tag: string) {
  meta.error_tags = meta.error_tags.includes(tag)
    ? meta.error_tags.filter((item) => item !== tag)
    : [...meta.error_tags, tag]
}

let seq = 0

const totalSize = computed(() => {
  const bytes = items.value.reduce((sum, item) => sum + Math.round((item.image.length * 3) / 4), 0)
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`
})

/** 答案图只关联单题：待入库恰好一道题时才启用，避免多题串答案 */
const answerEnabled = computed(() => items.value.length === 1)

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

async function addFiles(files: File[]) {
  const images = files.filter((file) => file.type.startsWith('image/'))
  if (!images.length) {
    pasteTip.value = '没有识别到图片。请先用截图工具截取题目，再回到这里粘贴，或直接拖入图片文件。'
    return
  }
  loading.value = true
  try {
    for (const file of images) {
      const raw = await fileToDataUrl(file)
      if (!raw) continue
      // 统一压到 1800px 宽、JPEG 0.92，避免题库体积被高清截图撑大
      const image = await compressImage(raw, 1800, 0.92)
      const element = await loadImage(image).catch(() => null)
      seq += 1
      items.value.push({
        id: seq,
        image,
        name: file.name || `截图${seq}`,
        width: element?.naturalWidth ?? 0,
        height: element?.naturalHeight ?? 0,
        subject: meta.subject.trim()
      })
    }
    pasteTip.value = ''
  } catch (error) {
    toast('图片处理失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    loading.value = false
    // 多题入库时答案图无法自动归属，直接丢弃避免错配
    if (items.value.length !== 1) answerImage.value = ''
  }
}

function onPaste(event: ClipboardEvent) {
  const target = event.target as HTMLElement | null
  // 在输入框里粘贴文字时不拦截
  if (target && /^(INPUT|TEXTAREA)$/.test(target.tagName)) return
  const files = Array.from(event.clipboardData?.items ?? [])
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => !!file)
  if (!files.length) {
    pasteTip.value = '剪贴板里没有图片。用 Win + Shift + S 截取题目后，回到这里按 Ctrl + V 即可。'
    return
  }
  event.preventDefault()
  void addFiles(files)
}

function onDrop(event: DragEvent) {
  dragging.value = false
  void addFiles(Array.from(event.dataTransfer?.files ?? []))
}

function onPick(event: Event) {
  const input = event.target as HTMLInputElement
  void addFiles(Array.from(input.files ?? []))
  input.value = ''
}

function removeItem(id: number) {
  items.value = items.value.filter((item) => item.id !== id)
  if (items.value.length !== 1) answerImage.value = ''
}

function clearAll() {
  items.value = []
  answerImage.value = ''
  pasteTip.value = ''
}

/** 答案截图：与题目图同样压缩，存进 question.answerImage，展示与导出都按原图 */
async function setAnswerFromFile(file: File) {
  if (!answerEnabled.value) {
    toast('答案图只支持关联单题，请先只保留一张题目截图', 'warning', 3600)
    return
  }
  if (!file.type.startsWith('image/')) {
    toast('答案请使用图片文件', 'warning')
    return
  }
  answerBusy.value = true
  try {
    const raw = await fileToDataUrl(file)
    if (!raw) throw new Error('读取图片失败')
    answerImage.value = await compressImage(raw, 1800, 0.92)
  } catch (error) {
    toast('答案图片处理失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    answerBusy.value = false
  }
}

function onAnswerPaste(event: ClipboardEvent) {
  const file = Array.from(event.clipboardData?.items ?? [])
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .find((item): item is File => !!item)
  if (!file) {
    toast('剪贴板里没有图片，请先截取答案再粘贴', 'warning', 3200)
    return
  }
  event.preventDefault()
  event.stopPropagation()
  void setAnswerFromFile(file)
}

function onAnswerDrop(event: DragEvent) {
  answerDragging.value = false
  const file = Array.from(event.dataTransfer?.files ?? []).find((item) => item.type.startsWith('image/'))
  if (file) void setAnswerFromFile(file)
}

function onAnswerPick(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void setAnswerFromFile(file)
}

function clearAnswer() {
  answerImage.value = ''
}

async function commit() {
  if (!items.value.length || busy.value) return
  busy.value = true
  try {
    const knowledge = meta.knowledge
      .split(/[，,、;；\s]+/)
      .map((name) => name.trim())
      .filter(Boolean)
    let count = 0
    // 答案图只在单题入库时关联，避免多题共用同一张答案
    const answer = items.value.length === 1 ? answerImage.value || undefined : undefined
    const studentName = state.students.find((s) => s.id === meta.student_id)?.name ?? ''
    let subjectCount = 0
    for (const item of items.value) {
      const subject = (item.subject || '').trim()
      if (subject) subjectCount += 1
      await createQuestion({
        paper_id: null,
        student_id: meta.student_id,
        studentName,
        subject,
        image: item.image,
        text: '',
        answer: '',
        answerImage: answer,
        question_type: meta.question_type,
        difficulty: meta.difficulty,
        knowledge,
        error_tags: [...meta.error_tags],
        channel: 'quick'
      })
      count += 1
    }
    // 给哪个学员录的题，就把当前学员切到谁，避免之后跳错题本看不到这些新题
    if (meta.student_id != null && meta.student_id !== ui.activeStudentId) {
      await setActiveStudent(meta.student_id)
    }
    items.value = []
    answerImage.value = ''
    meta.knowledge = ''
    savedCount.value += count
    emit('done', count)
    const subjectNote = subjectCount === count ? '' : subjectCount ? `（其中 ${subjectCount} 道已设科目）` : '（科目未填，可稍后在错题本批量设置）'
    toast(
      answer
        ? `已存入 ${count} 道图片题${subjectNote}（含答案图），导出时题干与答案都按原图排版`
        : `已存入 ${count} 道图片题${subjectNote}，导出时按原图排版，可稍后一键识别文字或补答案图`,
      'success',
      4200
    )
  } catch (error) {
    toast('存入失败：' + ((error as Error).message || '未知错误'), 'error')
  } finally {
    busy.value = false
  }
}

onMounted(() => window.addEventListener('paste', onPaste))
onBeforeUnmount(() => window.removeEventListener('paste', onPaste))
</script>

<template>
  <AppModal :title="'截图速存为题目'" :width="780" @close="emit('close')">
    <template #description>
      粘贴或拖入题目截图即可入库，不调用 AI、不识别文字。每张截图可单独设科目（批次科目可一键套用）；可选附一张答案截图，题库里会直接按原图展示答案。
    </template>

    <div
      class="shot-drop"
      :class="{ dragging }"
      @click="fileInput?.click()"
      @dragover.prevent="dragging = true"
      @dragleave.prevent="dragging = false"
      @drop.prevent="onDrop"
    >
      <input ref="fileInput" type="file" accept="image/*" multiple hidden @change="onPick" />
      <div class="shot-drop-icon">
        <Loader2 v-if="loading" :size="22" class="spin" />
        <ClipboardPaste v-else :size="22" />
      </div>
      <div class="shot-drop-title">
        {{ loading ? '正在处理图片…' : '按 Ctrl + V 粘贴截图，或点击选择图片' }}
      </div>
      <div class="hint">也可以把图片文件直接拖进来，支持一次多张 · 图片仅保存在本机</div>
    </div>

    <div v-if="pasteTip" class="shot-tip">{{ pasteTip }}</div>

    <div v-if="items.length" class="shot-head">
      <span class="hint">待入库 <strong style="color: var(--text)">{{ items.length }}</strong> 张 · 约 {{ totalSize }}</span>
      <button class="btn btn-ghost btn-sm" @click="clearAll"><Trash2 :size="12" /> 清空</button>
    </div>

    <div v-if="items.length" class="shot-grid">
      <div v-for="item in items" :key="item.id" class="shot-item">
        <div class="shot-thumb">
          <img :src="item.image" :alt="item.name" />
          <button class="shot-remove" title="移除这张" @click="removeItem(item.id)"><Trash2 :size="12" /></button>
          <div class="shot-meta">{{ item.width }}×{{ item.height }}</div>
        </div>
        <SubjectInput
          v-model="item.subject"
          class="shot-subject"
          :options="subjectCandidates"
          placeholder="科目（可留空）"
        />
      </div>
    </div>

    <div v-if="savedCount" class="shot-saved">
      <Sparkles :size="14" /> 本次已存入 {{ savedCount }} 道图片题，可继续粘贴下一题。
    </div>

    <div class="shot-answer">
      <div class="shot-answer-head">
        <span class="shot-answer-title">答案截图 <em>可选</em></span>
        <span class="hint">
          {{ answerEnabled ? '加上答案图后，题库里直接按原图显示答案，无需识别' : '待入库恰好 1 道题时可附加答案图' }}
        </span>
      </div>

      <div v-if="answerImage" class="shot-answer-filled">
        <img :src="answerImage" alt="答案截图" />
        <div class="shot-answer-bar">
          <span>答案图已就绪</span>
          <button type="button" class="shot-answer-btn" @click="answerInput?.click()">替换</button>
          <button type="button" class="shot-answer-btn" @click="clearAnswer">移除</button>
        </div>
      </div>

      <div
        v-else
        class="shot-answer-drop"
        :class="{ 'is-disabled': !answerEnabled, 'is-focused': answerFocused, dragging: answerDragging }"
        tabindex="0"
        title="点一下这里，再按 Ctrl + V 粘贴答案截图"
        @focus="answerFocused = true"
        @blur="answerFocused = false"
        @paste.stop="onAnswerPaste"
        @dragover.prevent="answerEnabled && (answerDragging = true)"
        @dragleave.prevent="answerDragging = false"
        @drop.prevent="onAnswerDrop"
      >
        <Loader2 v-if="answerBusy" :size="15" class="spin" />
        <ImagePlus v-else :size="15" />
        <span class="shot-answer-text">
          {{ answerEnabled ? '点一下这里，按 Ctrl + V 粘贴答案截图' : '先只保留一道题目，再添加答案图' }}
        </span>
        <button
          type="button"
          class="shot-answer-btn"
          :disabled="!answerEnabled || answerBusy"
          @click.stop="answerInput?.click()"
        >
          选择图片
        </button>
      </div>

      <input ref="answerInput" type="file" accept="image/*" hidden @change="onAnswerPick" />
    </div>

    <div class="shot-fields">
      <div v-if="state.students.length" class="field" style="grid-column: 1 / -1">
        <label class="label">学员</label>
        <select v-model.number="meta.student_id" class="select">
          <option :value="null">未指定学员</option>
          <option v-for="s in state.students" :key="s.id" :value="s.id">{{ s.name }} · {{ s.grade }}</option>
        </select>
      </div>
      <div class="field" style="grid-column: 1 / -1">
        <label class="label">科目</label>
        <div class="subject-row">
          <SubjectInput
            v-model="meta.subject"
            :options="subjectCandidates"
            chips
            placeholder="例如：物理，留空则记为「未设学科」"
          />
          <button
            type="button"
            class="btn btn-sm subject-apply"
            :disabled="!items.length"
            :title="items.length ? '把这里的科目套用到上面全部截图（之后仍可逐张修改）' : '先粘贴截图，再套用科目'"
            @click="applySubjectToAll"
          >
            应用到全部{{ items.length ? ` (${items.length})` : '' }}
          </button>
        </div>
        <div class="hint" style="margin-top: 6px">
          新粘贴的截图会沿用这里的科目；每张图下方也能单独改，留空即为「未设学科」，之后可在错题本批量补。
        </div>
      </div>
      <div class="field">
        <label class="label">题型</label>
        <select v-model="meta.question_type" class="select">
          <option v-for="type in QUESTION_TYPES" :key="type">{{ type }}</option>
        </select>
      </div>
      <div class="field">
        <label class="label">难度</label>
        <select v-model.number="meta.difficulty" class="select">
          <option v-for="(label, level) in DIFFICULTY_LABELS" :key="level" :value="Number(level)">
            {{ level }} · {{ label }}
          </option>
        </select>
      </div>
      <div class="field" style="grid-column: 1 / -1">
        <label class="label">知识点</label>
        <input v-model="meta.knowledge" class="input" placeholder="可留空，多个用逗号分隔，例如：牛顿第二定律,受力分析" />
        <div class="hint" style="margin-top: 4px">留空也能入库，之后识别时会由 AI 推荐知识点</div>
      </div>
      <div class="field" style="grid-column: 1 / -1">
        <label class="label">错因（可多选，也可留空）</label>
        <div class="tag-picker">
          <button
            v-for="tag in DEFAULT_ERROR_TAGS"
            :key="tag"
            type="button"
            class="tag-btn"
            :class="{ active: meta.error_tags.includes(tag) }"
            @click="toggleTag(tag)"
          >
            {{ tag }}
          </button>
        </div>
      </div>
    </div>

    <template #actions>
      <button class="btn" @click="emit('close')">{{ savedCount ? '完成' : '取消' }}</button>
      <button class="btn btn-primary" :disabled="!items.length || busy || loading" @click="commit">
        <Loader2 v-if="busy" :size="14" class="spin" />
        <ImagePlus v-else :size="14" />
        {{ busy ? '正在存入…' : `存入题库${items.length ? ` (${items.length})` : ''}` }}
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.shot-drop {
  border: 1.5px dashed #c7cee0;
  border-radius: var(--radius-lg);
  background: #fff;
  padding: 22px 18px;
  text-align: center;
  cursor: pointer;
  transition: all 0.16s;
}
.shot-drop:hover,
.shot-drop.dragging {
  border-color: var(--accent);
  background: #f8f8ff;
}
.shot-drop-icon {
  width: 46px;
  height: 46px;
  border-radius: 13px;
  background: #eef0ff;
  color: #4f46e5;
  display: grid;
  place-items: center;
  margin: 0 auto 10px;
}
.shot-drop-title {
  font-size: 13.5px;
  font-weight: 600;
  margin-bottom: 4px;
}
.shot-tip {
  margin-top: 10px;
  padding: 8px 11px;
  border-radius: 8px;
  background: #fdf6e7;
  color: #8a5b12;
  font-size: 12px;
  line-height: 1.6;
}
.shot-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 14px 0 8px;
}
.shot-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(144px, 1fr));
  gap: 10px;
  max-height: 300px;
  overflow-y: auto;
  padding: 2px;
}
.shot-item {
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  background: #fff;
  display: flex;
  flex-direction: column;
}
.shot-thumb {
  position: relative;
  aspect-ratio: 4 / 3;
  display: grid;
  place-items: center;
  background: #fbfcfe;
}
.shot-thumb img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.shot-subject {
  padding: 0 6px 7px;
}
.shot-subject :deep(.input) {
  height: 27px;
  padding: 0 7px;
  font-size: 11.5px;
}
.shot-remove {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.62);
  color: #fff;
  display: grid;
  place-items: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s;
}
.shot-item:hover .shot-remove {
  opacity: 1;
}
.shot-meta {
  position: absolute;
  left: 4px;
  bottom: 4px;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(15, 23, 42, 0.55);
  color: #fff;
  font-size: 10px;
  letter-spacing: 0.2px;
}
.shot-saved {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-top: 12px;
  padding: 9px 11px;
  border-radius: 8px;
  background: #eef7f2;
  color: #0f6e56;
  font-size: 12.5px;
}
.shot-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-top: 16px;
  border-top: 1px solid var(--border);
  padding-top: 14px;
}
.subject-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.subject-row > :first-child {
  flex: 1;
  min-width: 0;
}
.subject-apply {
  flex-shrink: 0;
  height: 30px;
  white-space: nowrap;
}
.shot-answer {
  margin-top: 14px;
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
.shot-answer-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}
.shot-answer-title {
  font-size: 12.5px;
  font-weight: 600;
}
.shot-answer-title em {
  margin-left: 4px;
  font-style: normal;
  font-weight: 400;
  font-size: 11.5px;
  color: var(--text-3);
}
.shot-answer-drop {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border: 1.5px dashed #c7cee0;
  border-radius: 10px;
  background: #fff;
  color: var(--text-2);
  font-size: 12.5px;
  cursor: pointer;
  outline: none;
  transition: all 0.16s;
}
.shot-answer-drop.is-focused {
  border-color: var(--accent);
  background: #f8f8ff;
  box-shadow: 0 0 0 3px rgba(79, 70, 229, 0.12);
}
.shot-answer-drop.dragging {
  border-color: var(--accent);
  background: #f8f8ff;
}
.shot-answer-drop.is-disabled {
  opacity: 0.62;
  background: var(--bg-soft);
  cursor: not-allowed;
}
.shot-answer-text {
  flex: 1;
  min-width: 0;
}
.shot-answer-btn {
  padding: 3px 9px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: #fff;
  color: var(--text-2);
  font-size: 11.5px;
  cursor: pointer;
  white-space: nowrap;
}
.shot-answer-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}
.shot-answer-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.shot-answer-filled {
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  background: #fbfcfe;
}
.shot-answer-filled img {
  display: block;
  width: 100%;
  max-height: 180px;
  object-fit: contain;
  background: #fff;
}
.shot-answer-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-top: 1px solid var(--border);
  background: #fff;
  font-size: 11.5px;
  color: var(--text-3);
}
.shot-answer-bar span {
  flex: 1;
}
.spin {
  animation: spin 0.8s linear infinite;
}
.tag-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.tag-btn {
  border: 1px solid var(--border);
  background: #fff;
  color: var(--text-2);
  font-size: 12px;
  padding: 4px 10px;
  border-radius: 999px;
  cursor: pointer;
  transition: all 0.14s;
}
.tag-btn:hover {
  border-color: #c7ceee;
}
.tag-btn.active {
  background: #eef0ff;
  border-color: #b9bdf0;
  color: #4f46e5;
  font-weight: 600;
}
</style>
