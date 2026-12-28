import { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, View } from 'react-native';
import { Asker, type Question } from './question';
import { radius, space } from './theme';
import { Button, Txt, useLook } from './ui';

const asker = new Asker();

/**
 * A question with a yes and a no, in the app's own direction and colours (Android's Alert follows the phone's language
 * and theme, not the app's). Back, a tap beside the box and `no` answer false. `tone`: 'danger' for what can't be
 * undone. It is drawn by <ConfirmHost />.
 */
export function confirm(title: string, text: string, yes: string, no: string, tone: Question['tone'] = 'plain'): Promise<boolean> {
  return asker.ask({ title, text, yes, no, tone });
}

/** The question on the screen is answered no: what it was about is no longer there (another company, the phone removed). */
export const dropQuestion = (): void => asker.drop();

/** How long the place of an answered question still takes the taps: longer than the two of a double tap are apart. */
const SETTLE_MS = 400;

/**
 * Where confirm()'s questions are shown: once in what App.tsx draws, inside LookCtx. The box goes at once with its
 * answer, but nothing under it can be tapped for a moment: the second of two quick taps on "Yes" landed on what the page
 * has in the same place (the "+" of the line that was being moved: one piece more went with the next transfer).
 */
export function ConfirmHost() {
  const { p, rtl } = useLook();
  const [question, setQuestion] = useState<Question | null>(null);
  const [settling, setSettling] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const leave = asker.host((q) => {
      clearTimeout(timer.current);
      setQuestion(q);
      setSettling(!q);
      if (!q) timer.current = setTimeout(() => setSettling(false), SETTLE_MS);
    });
    return () => { leave(); clearTimeout(timer.current); };
  }, []);
  if (!question) return settling ? <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={() => {}}><View style={{ flex: 1 }} /></Modal> : null;
  const say = (yes: boolean) => asker.answer(question, yes);
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => say(false)}>
      <View style={{ flex: 1, justifyContent: 'center', padding: space.xl, backgroundColor: p.scrim, direction: rtl ? 'rtl' : 'ltr' }}>
        {/* beside the box, not round it: a tap inside the box is no answer. Cancel says the same to a screen reader */}
        <Pressable onPress={() => say(false)} accessible={false} importantForAccessibility="no" style={{ position: 'absolute', top: 0, bottom: 0, start: 0, end: 0 }} />
        <View accessibilityRole="alert" accessibilityViewIsModal accessibilityLiveRegion="assertive"
          style={{ width: '100%', maxWidth: 420, maxHeight: '90%', alignSelf: 'center', padding: space.xl, gap: space.m, borderRadius: radius.l, borderWidth: 1, borderColor: p.line, backgroundColor: p.surface }}>
          <Txt v="headline" accessibilityRole="header">{question.title}</Txt>
          <ScrollView style={{ flexGrow: 0, flexShrink: 1 }}>
            <Txt tone="ink2">{question.text}</Txt>
          </ScrollView>
          <View style={{ flexDirection: 'row', gap: space.s, marginTop: space.s }}>
            <Button kind="secondary" label={question.no} onPress={() => say(false)} style={{ flex: 1 }} />
            <Button kind={question.tone === 'danger' ? 'danger' : 'primary'} label={question.yes} onPress={() => say(true)} style={{ flex: 1 }} />
          </View>
        </View>
      </View>
    </Modal>
  );
}
