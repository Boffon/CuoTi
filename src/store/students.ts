import { db } from '../db'
import type { Student } from '../types'
import { state, ui } from './state'
import { updateQuestion } from './questions'
import { updatePaper } from './papers'

function withoutId<T extends { id: number }>(value: T): Omit<T, 'id'> {
  const { id: _ignored, ...rest } = value
  return rest
}

export async function createStudent(input: {
  name: string
  grade: string
  school?: string
  subjects?: string[]
  guardian?: string
  contact?: string
  note?: string
  /** 下次上课日 YYYY-MM-DD */
  next_lesson_at?: string
}): Promise<Student> {
  const student: Student = {
    id: 0,
    name: input.name.trim(),
    grade: input.grade,
    school: input.school,
    subjects: [...(input.subjects ?? [])],
    guardian: input.guardian,
    contact: input.contact,
    note: input.note,
    next_lesson_at: input.next_lesson_at?.trim() || undefined,
    archived: false,
    created_at: new Date().toISOString()
  }
  const id = await db.put('students', withoutId(student))
  student.id = id
  state.students.push(student)
  state.students.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  if (ui.activeStudentId == null) ui.activeStudentId = id
  return student
}

export async function updateStudent(id: number, patch: Partial<Student>): Promise<void> {
  const index = state.students.findIndex((s) => s.id === id)
  if (index < 0) return
  const previousName = state.students[index].name
  const next: Student = { ...state.students[index], ...patch, id }
  next.subjects = [...(next.subjects ?? [])]
  state.students[index] = next
  await db.put('students', next)
  // 姓名改了，同步到试卷与题目快照，避免列表里出现旧名
  if (next.name && next.name !== previousName) {
    for (const paper of state.papers.filter((p) => p.student_id === id)) {
      await updatePaper(paper.id, { student_name: next.name })
    }
  }
}

/**
 * 删除学员：只断开归属，不动错题与练习记录。
 * 「学员」是可以毕业的，错题是他/她的历史，不能因为删人而消失。
 */
export async function deleteStudent(id: number): Promise<void> {
  for (const paper of state.papers.filter((p) => p.student_id === id)) {
    const index = state.papers.findIndex((p) => p.id === paper.id)
    if (index >= 0) {
      const next = { ...state.papers[index], student_id: null }
      state.papers[index] = next
      await db.put('papers', next)
    }
  }
  for (const question of state.questions.filter((q) => q.student_id === id)) {
    await updateQuestion(question.id, { student_id: null })
  }
  state.students = state.students.filter((s) => s.id !== id)
  await db.remove('students', id)
  if (ui.activeStudentId === id) ui.activeStudentId = state.students[0]?.id ?? null
}

export async function archiveStudent(id: number, archived: boolean): Promise<void> {
  await updateStudent(id, { archived })
}

export function activeStudent(): Student | undefined {
  return ui.activeStudentId == null ? undefined : state.students.find((s) => s.id === ui.activeStudentId)
}

/** 未归档学员，按姓名排序 */
export function visibleStudents(): Student[] {
  return state.students.filter((s) => !s.archived)
}
