import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SplashScreen } from '../screens/SplashScreen';
import { RegisterScreen } from '../screens/RegisterScreen';
import { LoginScreen } from '../screens/LoginScreen';
import { ForgotPasswordScreen } from '../screens/ForgotPasswordScreen';
import { CheckEmailScreen } from '../screens/CheckEmailScreen';
import { ResetPasswordScreen } from '../screens/ResetPasswordScreen';
import { MainTabNavigator } from './MainTabNavigator';
import { ProviderDetailScreen } from '../screens/ProviderDetailScreen';
import { CreateOrderScreen } from '../screens/CreateOrderScreen';
import { ChatRoomScreen } from '../screens/ChatRoomScreen';
import type { ExpertConversation } from '../services/expertChatService';
import { OrderDetailScreen } from '../screens/OrderDetailScreen';
import { EkycScreen } from '../screens/EkycScreen';
import { VideoCallScreen } from '../screens/VideoCallScreen';
import { LegalDocumentScreen } from '../screens/LegalDocumentScreen';
import { CallProvider } from '../context/CallContext';
import { NotificationProvider } from '../context/NotificationContext';
import { ExpertChatProvider } from '../context/ExpertChatContext';
import { IncomingCallModal } from '../components/IncomingCallModal';

export type RootStackParamList = {
  Splash: undefined;
  Register: undefined;
  Login: undefined;
  ForgotPassword: { email?: string } | undefined;
  CheckEmail: { email: string; cooldownSeconds?: number; expiresInSeconds?: number };
  ResetPassword: { email: string; resetToken: string };
  MainTabs: { screen?: string } | undefined;
  ProviderDetail: { providerId: string };
  CreateOrder: {
    providerId: string;
    providerName?: string;
    package: {
      id: string;
      name: string;
      durationDays: number;
      reportFrequencyDays?: number;
      maxPlants: number;
      price?: number;
      basePrice?: string;
      description?: string;
    };
  };
  OrderDetail: { orderId: string };
  ChatRoom: { conversationId: string; conversation?: ExpertConversation };
  Ekyc: undefined;
  VideoCall: {
    callId: string;
    session?: any;
    orderId?: string;
  };
  LegalDocument: {
    type: 'TERMS' | 'PRIVACY';
  };
};

export { navigationRef } from './navigationRef';
import { navigationRef } from './navigationRef';

const Stack = createNativeStackNavigator<RootStackParamList>();

export const AppNavigator: React.FC = () => {
  return (
    <CallProvider>
      <NotificationProvider>
        <ExpertChatProvider>
          <NavigationContainer ref={navigationRef}>
            <Stack.Navigator
              initialRouteName="Splash"
              screenOptions={{
                headerShown: false,
                animation: 'fade',
              }}
            >
              <Stack.Screen name="Splash" component={SplashScreen} />
              <Stack.Screen name="Login" component={LoginScreen} />
              <Stack.Screen name="Register" component={RegisterScreen} />
              <Stack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
              <Stack.Screen name="CheckEmail" component={CheckEmailScreen} />
              <Stack.Screen name="ResetPassword" component={ResetPasswordScreen} />
              <Stack.Screen name="MainTabs" component={MainTabNavigator} />
              <Stack.Screen name="ProviderDetail" component={ProviderDetailScreen} />
              <Stack.Screen name="CreateOrder" component={CreateOrderScreen} />
              <Stack.Screen name="OrderDetail" component={OrderDetailScreen} />
              <Stack.Screen name="ChatRoom" component={ChatRoomScreen} />
              <Stack.Screen name="Ekyc" component={EkycScreen} />
              <Stack.Screen
                name="VideoCall"
                component={VideoCallScreen}
                options={{ animation: 'slide_from_bottom' }}
              />
              <Stack.Screen name="LegalDocument" component={LegalDocumentScreen} />
            </Stack.Navigator>

            {/* Global Incoming Call Overlay */}
            <IncomingCallModal
              onAccept={(session) => {
                if (navigationRef.isReady()) {
                  navigationRef.navigate('VideoCall', {
                    callId: session.call.id,
                    session,
                    orderId: session.call.orderId,
                  });
                }
              }}
            />
          </NavigationContainer>
        </ExpertChatProvider>
      </NotificationProvider>
    </CallProvider>
  );
};
