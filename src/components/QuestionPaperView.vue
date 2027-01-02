<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Brain, Columns2, ImagePlus, Loader2, Save, Sparkles, Tag, X } from 'lucide-vue-next'
import ContentEditor from './ContentEditor.vue'
import AppModal from './AppModal.vue'
import { compressImage } from '../utils/image'
import { hasContentDoc } from '../utils/layout'
import { renderMathText } from '../utils/mathText'
import { normalizeNumberedList } from '../utils/text'
import { toast } from '../composables/toast'
import type { AnswerBlock, AnswerImageBlock, ContentDoc } from '../types'

const props = defineProps<{
  modelValue: ContentDoc
  image: string
  title: string
  dirty: boolean
  answer: string
  answerBlocks: AnswerBlock[]
  answerImage: string
  analysis: string
  knowledge: string[]
  aiBusy: '' | 'knowledge' | 'analysis'
  answerRecognizing: boolean
  recognizing: boolean
  recognizeStatus: string
}>()

const emit = defineEmits<{
  (event: 'update:modelValue', value: ContentDoc): void
  (event: 'save'): void
  (event: 'relayout'): void
  (event: 'close'): void
  (event: 'update:answer', value: string): void
  (event: 'update:answer-image', value: string): void
  (event: 'update:analysis', value: string): void
  (event: 'update:knowledge', value: string[]): void
  (event: 'recognize-answer', imageDataUrl: string): void
  (event: 'ai', kind: 'knowledge' | 'analysis'): void
}>()

const compare = ref(true)
const knowledgeInput = ref('')
const answerBox = ref<HTMLTextAreaElement | null>(null)
const answerFileInput = ref<HTMLInputElement | null>(null)
const analysisBox = ref<HTMLTextAreaElement | null>(null)
const answerEditing = ref(false)
const analysisEditing = ref(false)
const answerPreview = ref('')
const figurePreview = ref<AnswerImageBlock | null>(null)
const answerImageRatio = ref(0)
const pendingImage = ref('')
const answerImageBlock = ref<HTMLElement | null>(null)
const answerImageFlash = ref(false)
let flashTimer = 0

const answerHtml = computed(() => renderMathText(normalizeNumberedList(props.answer)))
const analysisHtml = computed(() => renderMathText(normalizeNumberedList(props.analysis)))
const figurePreviewStyle = computed(() => (figurePreview.value ? figureStyle(figurePreview.value, true) : {}))
const answerFigures = computed(() => props.answerBlocks.filter((block): block is AnswerImageBlock => block.type === 'image'))
const hasAnswerContent = computed(() => !!props.answer.trim() || props.answerBlocks.length > 0 || !!props.answerImage)
/** 答案只有图片（图片题）：直接整图展示，不依赖任何识别结果 */
const answerImageOnly = computed(() => !!props.answerImage && !props.answer.trim() && !props.answerBlocks.length)
const hasContent = computed(() => hasContentDoc(props.modelValue))

/** 图片块按 answerImage 的相对坐标裁剪渲染，避免把同一张图再存一份 */
function figureStyle(block: AnswerImageBlock, full = false): Record<string, string> {
  const [x, y, w, h] = block.bbox
  const ratio = answerImageRatio.value || 4 / 3
  const safeW = Math.min(1, Math.max(0.01, w))
  const safeH = Math.min(1, Math.max(0.01, h))
  const percent = (start: number, size: number) => (size >= 1 ? 0 : (Math.min(start, 1 - size) / (1 - size)) * 100)
  return {
    width: full ? '100%' : `${Math.round(Math.min(1, Math.max(0.1, block.width)) * 100)}%`,
    aspectRatio: `${safeW * ratio} / ${safeH}`,
    backgroundImage: `url("${props.answerImage}")`,
    backgroundSize: `${100 / safeW}% ${100 / safeH}%`,
    backgroundPosition: `${percent(x, safeW)}% ${percent(y, safeH)}%`,
    backgroundRepeat: 'no-repeat'
  }
}

function figureRowStyle(block: AnswerImageBlock): Record<string, string> {
  return {
    justifyContent: block.align === 'center' ? 'center' : block.align === 'right' ? 'flex-end' : 'flex-start'
  }
}

function blockHtml(text: string): string {
  return renderMathText(normalizeNumberedList(text))
}

watch(
  () => props.answerImage,
  (src) => {
    answerImageRatio.value = 0
    if (!src) return
    const image = new Image()
    image.onload = () => {
      if (props.answerImage === src) answerImageRatio.value = image.naturalWidth / image.naturalHeight || 0
    }
    image.src = src
  },
  { immediate: true }
)

function update(value: ContentDoc) {
  emit('update:modelValue', value)
}

function grow(element: HTMLTextAreaElement | null) {
  if (!element) return
  element.style.height = 'auto'
  element.style.height = `${element.scrollHeight}px`
}

function onAnswerInput(event: Event) {
  const element = event.target as HTMLTextAreaElement
  emit('update:answer', element.value)
  grow(element)
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
}

/** 只把图片放进答案框供预览，不自动识别；识别由「AI 识别答案」触发 */
async function useAnswerImage(file: Blob) {
  if (!file.type.startsWith('image/')) {
    toast('请选择图片文件', 'warning')
    return
  }
  try {
    const raw = await readAsDataUrl(file)
    if (!raw) throw new Error('图片读取失败')
    applyAnswerImage(await compressImage(raw))
  } catch {
    toast('图片读取失败，请重试', 'error')
  }
}

/** 答案图只在右栏展示，这里给出位置提示并高亮右栏区块 */
function revealAnswerImageBlock() {
  if (!compare.value) return
  void nextTick(() => {
    answerImageBlock.value?.scrollIntoView({ block: 'nearest' })
    answerImageFlash.value = true
    window.clearTimeout(flashTimer)
    flashTimer = window.setTimeout(() => {
      answerImageFlash.value = false
    }, 1600)
  })
}

function applyAnswerImage(dataUrl: string) {
  if (props.answer.trim() || props.answerBlocks.length) {
    pendingImage.value = dataUrl
    return
  }
  emit('update:answer-image', dataUrl)
  toast(
    compare.value
      ? '已放入答案图片，将直接按原图展示；如需文字版再点「AI 识别答案」'
      : '已放入答案图片，将直接按原图展示；如需文字版可「显示右栏」再识别',
    'info',
    3600
  )
  revealAnswerImageBlock()
}

function confirmReplaceWithImage() {
  const dataUrl = pendingImage.value
  pendingImage.value = ''
  if (!dataUrl) return
  emit('update:answer-image', dataUrl)
  emit('update:answer', '')
  toast(
    compare.value
      ? '已用图片替换答案文字，答案按原图展示；如需文字版再点「AI 识别答案」'
      : '已用图片替换答案文字，答案按原图展示；如需文字版可「显示右栏」再识别',
    'info',
    3600
  )
  revealAnswerImageBlock()
}

function removeAnswerImage() {
  if (props.answerRecognizing) return
  emit('update:answer-image', '')
}

function recognizeAnswer() {
  if (props.answerRecognizing) return
  if (!props.answerImage) {
    toast('请先粘贴或导入答案图片，再点「AI 识别答案」', 'warning', 3600)
    return
  }
  emit('recognize-answer', props.answerImage)
}

function onAnswerFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void useAnswerImage(file)
}

function onAnswerPaste(event: ClipboardEvent) {
  const items = event.clipboardData?.items
  if (!items) return
  const imageItem = Array.from(items).find((item) => item.kind === 'file' && item.type.startsWith('image/'))
  const file = imageItem?.getAsFile()
  if (!file) return
  event.preventDefault()
  void useAnswerImage(file)
}

function onAnalysisInput(event: Event) {
  const element = event.target as HTMLTextAreaElement
  emit('update:analysis', element.value)
  grow(element)
}

function addKnowledge() {
  const name = knowledgeInput.value.trim()
  if (!name) return
  if (!props.knowledge.includes(name)) emit('update:knowledge', [...props.knowledge, name])
  knowledgeInput.value = ''
}

function removeKnowledge(name: string) {
  emit(
    'update:knowledge',
    props.knowledge.filter((item) => item !== name)
  )
}

watch(
  () => props.answer,
  () => nextTick(() => grow(answerBox.value))
)
watch(
  () => props.analysis,
  () => nextTick(() => grow(analysisBox.value))
)
watch(answerEditing, (editing) => {
  if (!editing) return
  nextTick(() => {
    const box = answerBox.value
    box?.focus()
    box?.setSelectionRange(box.value.length, box.value.length)
    grow(box)
  })
})
watch(analysisEditing, (editing) => {
  if (!editing) return
  nextTick(() => {
    const box = analysisBox.value
    box?.focus()
    box?.setSelectionRange(box.value.length, box.value.length)
    grow(box)
  })
})
onMounted(() =>
  nextTick(() => {
    grow(answerBox.value)
    grow(analysisBox.value)
  })
)
</script>

<template>
  <teleport to="body">
    <div class="paper-mask" role="dialog" aria-modal="true">
      <div class="paper-panel">
        <header class="paper-head">
          <div class="paper-title">
            <span>{{ props.title }}</span>
            <span v-if="props.dirty" class="badge badge-amber">未保存</span>
          </div>
          <div class="paper-actions">
            <button class="btn btn-ghost btn-sm" @click="compare = !compare">
              <Columns2 :size="14" /> {{ compare ? '只看排版' : '对照原图' }}
            </button>
            <button class="btn btn-ghost btn-sm" :disabled="props.recognizing" @click="emit('relayout')">
              <Loader2 v-if="props.recognizing" :size="14" class="spin" />
              <Sparkles v-else :size="14" />
              {{ hasContent ? '重新识别' : 'AI识别' }}
            </button>
            <button class="btn btn-primary btn-sm" :disabled="!props.dirty" @click="emit('save')">
              <Save :size="14" /> 保存
            </button>
            <button class="btn btn-ghost btn-icon" title="关闭" @click="emit('close')">
              <X :size="16" />
            </button>
          </div>
        </header>

        <div class="paper-body" :class="{ 'paper-body--compare': compare }">
          <input ref="answerFileInput" type="file" accept="image/*" class="paper-file-input" @change="onAnswerFileChange" />
          <div class="paper-stage">
            <article class="paper-sheet">
              <div v-if="!hasContent" class="paper-doc-empty">
                <div class="paper-doc-empty-title">尚未生成题目文档</div>
                <div class="paper-doc-empty-desc">点击「AI识别」把原图转成可编辑的排版，也可以直接在下方手动录入。</div>
                <button type="button" class="paper-ai-btn" :disabled="props.recognizing" @click="emit('relayout')">
                  <Loader2 v-if="props.recognizing" :size="12" class="spin" />
                  <Sparkles v-else :size="12" />
                  {{ props.recognizing ? '正在识别…' : 'AI识别' }}
                </button>
              </div>
              <div v-if="props.recognizing && props.recognizeStatus" class="paper-recognize-status">
                <Loader2 :size="12" class="spin" /> {{ props.recognizeStatus }}
              </div>

              <ContentEditor
                :model-value="props.modelValue"
                :source-image="props.image"
                variant="paper"
                @update:model-value="update"
              />

              <div class="paper-divider"><span>教师参考</span></div>

              <section class="paper-section">
                <header class="paper-section-head">
                  <h3 class="paper-section-title">
                    参考答案
                    <span v-if="answerImageOnly" class="paper-answer-mode">图片答案 · 原图展示</span>
                  </h3>
                  <div v-if="props.answerImage" class="paper-section-actions">
                    <button
                      type="button"
                      class="paper-ai-btn"
                      :disabled="props.answerRecognizing"
                      title="把这张答案原图识别成文字与公式（可随时再点）"
                      @click="recognizeAnswer"
                    >
                      <Loader2 v-if="props.answerRecognizing" :size="12" class="spin" />
                      <Sparkles v-else :size="12" /> AI 识别
                    </button>
                    <button
                      type="button"
                      class="paper-ai-btn"
                      :disabled="props.answerRecognizing"
                      @click="answerFileInput?.click()"
                    >
                      <ImagePlus :size="12" /> 替换答案图
                    </button>
                  </div>
                  <button
                    v-else
                    type="button"
                    class="paper-ai-btn"
                    :disabled="props.answerRecognizing"
                    @click="answerFileInput?.click()"
                  >
                    <ImagePlus :size="12" /> 导入答案图
                  </button>
                </header>
                <div v-if="!compare" class="paper-answer-aside-hint">
                  <span>{{ hasAnswerContent ? '答案已在下方展示；替换或识别可打开右栏' : '答案原图在右侧栏导入与识别' }}</span>
                  <button type="button" class="paper-link-btn" @click="compare = true">显示右栏</button>
                </div>
                <div class="paper-answer-body" tabindex="0" @paste="onAnswerPaste">
                  <template v-if="!answerEditing">
                    <div
                      class="paper-answer-view"
                      :class="{ 'is-empty': !hasAnswerContent }"
                      title="点击可编辑"
                      @click="answerEditing = true"
                    >
                      <div v-if="props.answerBlocks.length" class="answer-blocks">
                        <template v-for="(block, index) in props.answerBlocks" :key="index">
                          <div
                            v-if="block.type === 'text' && block.text"
                            class="answer-block-text"
                            v-html="blockHtml(block.text)"
                          />
                          <div v-else-if="block.type === 'image'" class="answer-figure-row" :style="figureRowStyle(block)">
                            <button
                              type="button"
                              class="answer-figure"
                              :style="figureStyle(block)"
                              title="点击放大预览"
                              @click.stop="figurePreview = block"
                            />
                          </div>
                        </template>
                      </div>
                      <div v-else-if="props.answer.trim()" class="paper-richtext" v-html="answerHtml" />
                      <div v-else-if="props.answerImage" class="paper-answer-figure">
                        <img
                          :src="props.answerImage"
                          alt="参考答案图片"
                          title="点击放大预览"
                          @click.stop="answerPreview = props.answerImage"
                        />
                        <button type="button" class="paper-link-btn" @click.stop="answerEditing = true">
                          改为手动输入文字答案
                        </button>
                      </div>
                      <span v-else class="paper-placeholder">尚未填写；可直接输入文字，或粘贴答案截图，会按原图展示</span>
                    </div>
                  </template>
                  <template v-else>
                    <div v-if="answerFigures.length" class="paper-answer-edit-note">
                      手动编辑按纯文本保存；答案中的 {{ answerFigures.length }} 张图会保留在下方作为附图，图片与文字的原始相对位置可能改变。
                    </div>
                    <textarea
                      ref="answerBox"
                      class="paper-textarea"
                      :value="props.answer"
                      rows="2"
                      spellcheck="false"
                      placeholder="尚未填写；可直接输入文字，或粘贴答案截图，会按原图展示"
                      @input="onAnswerInput"
                      @blur="answerEditing = false"
                    />
                    <div v-if="answerFigures.length" class="answer-blocks answer-blocks--editing">
                      <div class="answer-figure-caption">答案附图</div>
                      <div
                        v-for="(figure, index) in answerFigures"
                        :key="'figure' + index"
                        class="answer-figure-row"
                        :style="figureRowStyle(figure)"
                      >
                        <button
                          type="button"
                          class="answer-figure"
                          :style="figureStyle(figure)"
                          title="点击放大预览"
                          @mousedown.prevent
                          @click.stop="figurePreview = figure"
                        />
                      </div>
                    </div>
                  </template>
                </div>
              </section>

              <section class="paper-section">
                <header class="paper-section-head">
                  <h3 class="paper-section-title">知识点</h3>
                  <button
                    type="button"
                    class="paper-ai-btn"
                    :disabled="!!props.aiBusy"
                    @click="emit('ai', 'knowledge')"
                  >
                    <Loader2 v-if="props.aiBusy === 'knowledge'" :size="12" class="spin" />
                    <Tag v-else :size="12" />
                    {{ props.knowledge.length ? '重新推荐' : '推荐知识点' }}
                  </button>
                </header>
                <div class="paper-knowledge">
                  <span v-for="name in props.knowledge" :key="name" class="paper-knowledge-chip">
                    {{ name }}
                    <button type="button" class="paper-chip-remove" @click="removeKnowledge(name)">
                      <X :size="10" />
                    </button>
                  </span>
                  <span v-if="!props.knowledge.length" class="paper-empty">尚未标注知识点</span>
                </div>
                <div class="paper-knowledge-add">
                  <input
                    v-model="knowledgeInput"
                    class="paper-knowledge-input"
                    placeholder="输入知识点，回车添加"
                    @keydown.enter.prevent="addKnowledge"
                  />
                  <button type="button" class="paper-add-btn" @click="addKnowledge">添加</button>
                </div>
              </section>

              <section class="paper-section">
                <header class="paper-section-head">
                  <h3 class="paper-section-title">题目理解</h3>
                  <button
                    type="button"
                    class="paper-ai-btn"
                    :disabled="!!props.aiBusy"
                    @click="emit('ai', 'analysis')"
                  >
                    <Loader2 v-if="props.aiBusy === 'analysis'" :size="12" class="spin" />
                    <Brain v-else :size="12" />
                    {{ props.analysis ? '重新分析' : 'AI 分析' }}
                  </button>
                </header>
                <div
                  v-if="!analysisEditing"
                  class="paper-answer-view"
                  :class="{ 'is-empty': !props.analysis.trim() }"
                  title="点击可编辑"
                  @click="analysisEditing = true"
                >
                  <div v-if="props.analysis.trim()" class="paper-richtext" v-html="analysisHtml" />
                  <span v-else class="paper-placeholder">尚未生成，可手动填写或点击 AI 分析</span>
                </div>
                <textarea
                  v-else
                  ref="analysisBox"
                  class="paper-textarea"
                  :value="props.analysis"
                  rows="3"
                  spellcheck="false"
                  placeholder="尚未生成，可手动填写或点击 AI 分析"
                  @input="onAnalysisInput"
                  @blur="analysisEditing = false"
                />
              </section>
            </article>
          </div>

          <aside v-if="compare" class="paper-source">
            <div class="paper-source-head">
              <span>原图裁剪</span>
              <span class="paper-source-hint">对照校对</span>
            </div>
            <img v-if="props.image" :src="props.image" alt="原图裁剪" />
            <div v-else class="hint">没有原图</div>

            <section class="paper-answer-block">
              <div class="paper-source-head">
                <span>答案原图</span>
                <div class="paper-answer-block-actions">
                  <button
                    type="button"
                    class="paper-ai-btn"
                    :disabled="props.answerRecognizing"
                    @click="answerFileInput?.click()"
                  >
                    <ImagePlus :size="12" /> {{ props.answerImage ? '替换图片' : '导入图片' }}
                  </button>
                  <button
                    type="button"
                    class="paper-ai-btn"
                    :disabled="props.answerRecognizing"
                    @click="recognizeAnswer"
                  >
                    <Loader2 v-if="props.answerRecognizing" :size="12" class="spin" />
                    <Sparkles v-else :size="12" /> AI 识别答案
                  </button>
                </div>
              </div>
              <div v-if="props.answerRecognizing" class="paper-answer-status">
                <Loader2 :size="12" class="spin" /> 正在识别图片中的文字与公式…
              </div>
              <div
                v-if="props.answerImage"
                ref="answerImageBlock"
                class="paper-answer-image"
                :class="{ 'is-thumb': hasAnswerContent, 'is-flash': answerImageFlash }"
              >
                <img
                  :src="props.answerImage"
                  alt="答案图片"
                  title="点击放大预览"
                  @click="answerPreview = props.answerImage"
                />
                <div class="paper-answer-image-bar">
                  <span>答案图片</span>
                  <button type="button" @click="answerPreview = props.answerImage">预览</button>
                  <button type="button" :disabled="props.answerRecognizing" @click="answerFileInput?.click()">
                    替换
                  </button>
                  <button type="button" :disabled="props.answerRecognizing" @click="removeAnswerImage">移除</button>
                </div>
              </div>
              <div v-else class="paper-answer-empty">
                还没有答案图片，可点「导入图片」，或在左侧答案区直接粘贴截图
              </div>
            </section>
          </aside>
        </div>

        <AppModal v-if="pendingImage" title="用图片替换答案文字？" :width="440" :z-index="95" @close="pendingImage = ''">
          <template #description>
            当前参考答案文字会被清空并替换为该图片，之后仍可点「AI 识别答案」转回文字。
          </template>
          <div class="paper-answer-preview">
            <img :src="pendingImage" alt="待替换的答案图片" />
          </div>
          <template #actions>
            <button class="btn" @click="pendingImage = ''">取消</button>
            <button class="btn btn-primary" @click="confirmReplaceWithImage">替换为图片</button>
          </template>
        </AppModal>

        <AppModal v-if="answerPreview" title="答案图片预览" :width="720" :z-index="95" @close="answerPreview = ''">
          <div class="paper-answer-preview">
            <img :src="answerPreview" alt="答案图片" />
          </div>
        </AppModal>

        <AppModal v-if="figurePreview" title="答案插图预览" :width="760" :z-index="95" @close="figurePreview = null">
          <div class="paper-answer-figure-preview" :style="figurePreviewStyle" />
        </AppModal>
      </div>
    </div>
  </teleport>
</template>

<style scoped src="./QuestionPaperView.css"></style>